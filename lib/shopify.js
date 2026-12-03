// Shopify Admin GraphQL sync: orders, line items, refunds, products -> SQLite.
const { db } = require('./db');
const { decrypt } = require('./crypto');
const flowmail = require('./flowmail');

const API_VERSION = process.env.SHOPIFY_API_VERSION || '2026-04';
const tokenCache = new Map(); // storeId -> { token, exp }

function normDomain(d) {
  d = String(d || '').trim().toLowerCase().replace(/^https?:\/\//, '').replace(/\/.*$/, '');
  if (d && !d.includes('.')) d += '.myshopify.com';
  return d;
}

async function getToken(store) {
  if (store.auth_type === 'token') return decrypt(store.enc_token);
  if (store.auth_type === 'flowmail') return flowmail.getToken(store.flowmail_id);
  const cached = tokenCache.get(store.id);
  if (cached && cached.exp > Date.now() + 60_000) return cached.token;
  // Dev Dashboard app installed on a store in your own organization: client credentials grant (24h token)
  const res = await fetch(`https://${store.domain}/admin/oauth/access_token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'client_credentials',
      client_id: decrypt(store.enc_client_id),
      client_secret: decrypt(store.enc_client_secret),
    }),
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`Token request failed (${res.status}): ${text.slice(0, 300)}`);
  const j = JSON.parse(text);
  tokenCache.set(store.id, { token: j.access_token, exp: Date.now() + (j.expires_in || 86399) * 1000 });
  return j.access_token;
}

const sleep = ms => new Promise(r => setTimeout(r, ms));

async function gql(store, query, variables = {}, attempt = 0) {
  const token = await getToken(store);
  const res = await fetch(`https://${store.domain}/admin/api/${API_VERSION}/graphql.json`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Shopify-Access-Token': token },
    body: JSON.stringify({ query, variables }),
  });
  if (res.status === 429 || res.status >= 500) {
    if (attempt > 5) throw new Error(`Shopify HTTP ${res.status}`);
    await sleep(2000 * (attempt + 1));
    return gql(store, query, variables, attempt + 1);
  }
  if (res.status === 401 && store.auth_type === 'flowmail' && attempt === 0) { flowmail.forget(store.flowmail_id); return gql(store, query, variables, attempt + 1); }
  const j = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`Shopify HTTP ${res.status}: ${JSON.stringify(j).slice(0, 300)}`);
  if (j.errors) {
    const throttled = j.errors.some(e => e.extensions?.code === 'THROTTLED');
    if (throttled && attempt <= 8) { await sleep(2000 * (attempt + 1)); return gql(store, query, variables, attempt + 1); }
    const err = new Error(j.errors.map(e => e.message).join('; '));
    err.codes = j.errors.map(e => e.extensions?.code);
    throw err;
  }
  // Respect the leaky bucket: wait if we're running low.
  const t = j.extensions?.cost?.throttleStatus;
  if (t && t.currentlyAvailable < 300) await sleep(Math.ceil((300 - t.currentlyAvailable) / (t.restoreRate || 50)) * 1000);
  return j.data;
}

const ORDERS_Q = (lines) => `query($first:Int!,$after:String,$q:String){
 orders(first:$first, after:$after, sortKey:UPDATED_AT, query:$q){
  pageInfo{hasNextPage endCursor}
  nodes{ id name createdAt processedAt updatedAt cancelledAt test taxesIncluded
   totalPriceSet{shopMoney{amount currencyCode}}
   totalShippingPriceSet{shopMoney{amount}}
   totalTaxSet{shopMoney{amount}}
   totalDiscountsSet{shopMoney{amount}}
   lineItems(first:${lines}){nodes{ id quantity sku title product{id} variant{id}
     originalTotalSet{shopMoney{amount}}
     discountAllocations{allocatedAmountSet{shopMoney{amount}}}
     taxLines{priceSet{shopMoney{amount}}} }}
   refunds{ id createdAt totalRefundedSet{shopMoney{amount}}
     refundLineItems(first:${lines}){nodes{ quantity lineItem{id product{id} sku} subtotalSet{shopMoney{amount}} totalTaxSet{shopMoney{amount}} }}
     refundShippingLines(first:5){nodes{ subtotalAmountSet{shopMoney{amount}} }} }
  }}}`;

const num = v => Number(v?.shopMoney?.amount ?? v ?? 0) || 0;
const gid = v => (v ? String(v).split('/').pop() : null);

function localDay(iso, tz) {
  try {
    return new Intl.DateTimeFormat('en-CA', { timeZone: tz || 'UTC', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(iso));
  } catch { return String(iso).slice(0, 10); }
}

const stmts = {
  delLines: db.prepare('DELETE FROM order_lines WHERE store_id=? AND order_id=?'),
  delRefunds: db.prepare('DELETE FROM refunds WHERE store_id=? AND order_id=?'),
  delRLines: db.prepare('DELETE FROM refund_lines WHERE store_id=? AND order_id=?'),
  delOrder: db.prepare('DELETE FROM orders WHERE store_id=? AND id=?'),
  insOrder: db.prepare(`INSERT OR REPLACE INTO orders(store_id,id,name,created_at,day,currency,cancelled,gross,discounts,shipping,taxes,total_sales,taxes_included)
    VALUES(@store_id,@id,@name,@created_at,@day,@currency,@cancelled,@gross,@discounts,@shipping,@taxes,@total_sales,@taxes_included)`),
  insLine: db.prepare(`INSERT OR REPLACE INTO order_lines(store_id,order_id,line_id,day,product_id,variant_id,sku,title,qty,gross,discounts,taxes,total_sales)
    VALUES(@store_id,@order_id,@line_id,@day,@product_id,@variant_id,@sku,@title,@qty,@gross,@discounts,@taxes,@total_sales)`),
  insRefund: db.prepare('INSERT OR REPLACE INTO refunds(store_id,id,order_id,day,total,shipping) VALUES(?,?,?,?,?,?)'),
  insRLine: db.prepare('INSERT INTO refund_lines(store_id,refund_id,order_id,line_id,day,product_id,sku,qty,amount) VALUES(?,?,?,?,?,?,?,?,?)'),
};

const saveOrder = db.transaction((storeId, tz, o) => {
  const oid = gid(o.id);
  stmts.delLines.run(storeId, oid); stmts.delRefunds.run(storeId, oid); stmts.delRLines.run(storeId, oid);
  if (o.test) { stmts.delOrder.run(storeId, oid); return; }
  // Shopify sales reports date an order by processedAt (differs from createdAt for imported/draft orders)
  const day = localDay(o.processedAt || o.createdAt, tz);
  let gross = 0;
  for (const li of o.lineItems.nodes) {
    const g = num(li.originalTotalSet);
    const disc = (li.discountAllocations || []).reduce((s, d) => s + num(d.allocatedAmountSet), 0);
    const tax = (li.taxLines || []).reduce((s, t) => s + num(t.priceSet), 0);
    gross += g;
    stmts.insLine.run({
      store_id: storeId, order_id: oid, line_id: gid(li.id), day,
      product_id: gid(li.product?.id), variant_id: gid(li.variant?.id), sku: li.sku || null, title: li.title,
      qty: li.quantity, gross: g, discounts: disc, taxes: tax,
      // Product "Total sales" = price - discounts (+ tax when prices exclude tax). Shipping isn't per product.
      total_sales: g - disc + (o.taxesIncluded ? 0 : tax),
    });
  }
  stmts.insOrder.run({
    store_id: storeId, id: oid, name: o.name, created_at: o.createdAt, day,
    currency: o.totalPriceSet?.shopMoney?.currencyCode, cancelled: o.cancelledAt ? 1 : 0,
    gross, discounts: num(o.totalDiscountsSet), shipping: num(o.totalShippingPriceSet),
    taxes: num(o.totalTaxSet), total_sales: num(o.totalPriceSet), taxes_included: o.taxesIncluded ? 1 : 0,
  });
  for (const r of o.refunds || []) {
    const rid = gid(r.id), rday = localDay(r.createdAt, tz);
    const ship = (r.refundShippingLines?.nodes || []).reduce((s, x) => s + num(x.subtotalAmountSet), 0);
    stmts.insRefund.run(storeId, rid, oid, rday, num(r.totalRefundedSet), ship);
    for (const rl of r.refundLineItems?.nodes || []) {
      stmts.insRLine.run(storeId, rid, oid, gid(rl.lineItem?.id), rday, gid(rl.lineItem?.product?.id), rl.lineItem?.sku || null,
        rl.quantity, num(rl.subtotalSet) + num(rl.totalTaxSet));
    }
  }
});

async function syncProducts(store) {
  let after = null;
  const up = db.prepare('INSERT OR REPLACE INTO products(store_id,id,title,status) VALUES(?,?,?,?)');
  do {
    const d = await gql(store, `query($after:String){ products(first:250, after:$after){ pageInfo{hasNextPage endCursor} nodes{ id title status } } }`, { after });
    db.transaction(() => { for (const p of d.products.nodes) up.run(store.id, gid(p.id), p.title, p.status); })();
    after = d.products.pageInfo.hasNextPage ? d.products.pageInfo.endCursor : null;
  } while (after);
}

const running = new Set();

async function syncStore(storeId, { full = false } = {}) {
  if (running.has(storeId)) return { skipped: true };
  running.add(storeId);
  const store = db.prepare('SELECT * FROM stores WHERE id=?').get(storeId);
  const setStatus = (status, err = null, extra = {}) =>
    db.prepare('UPDATE stores SET sync_status=?, sync_error=?, last_sync=COALESCE(?, last_sync) WHERE id=?').run(status, err, extra.last_sync || null, storeId);
  try {
    setStatus('syncing');
    const info = await gql(store, '{ shop { name currencyCode ianaTimezone myshopifyDomain } currentAppInstallation { accessScopes { handle } } }');
    const allOrders = (info.currentAppInstallation?.accessScopes || []).some(x => x.handle === 'read_all_orders');
    db.prepare('UPDATE stores SET currency=?, timezone=? WHERE id=?').run(info.shop.currencyCode, info.shop.ianaTimezone, storeId);
    store.currency = info.shop.currencyCode; store.timezone = info.shop.ianaTimezone;
    await syncProducts(store);

    const startedAt = new Date().toISOString();
    let since;
    if (full || !store.last_sync) {
      since = new Date(Date.now() - (store.backfill_days || 120) * 86400_000).toISOString();
    } else {
      since = new Date(new Date(store.last_sync).getTime() - 2 * 3600_000).toISOString(); // 2h overlap
    }
    // Orders updated since `since` (refunds update the order, so refunds are caught too).
    // Without read_all_orders Shopify only returns orders from the last 60 days.
    if (full || !store.last_sync) {
      const limit = allOrders ? since : new Date(Math.max(new Date(since).getTime(), Date.now() - 60 * 86400_000)).toISOString();
      db.prepare('UPDATE stores SET history_from=?, has_all_orders=? WHERE id=?').run(localDay(limit, store.timezone), allOrders ? 1 : 0, storeId);
    } else db.prepare('UPDATE stores SET has_all_orders=? WHERE id=?').run(allOrders ? 1 : 0, storeId);
    const q = full || !store.last_sync ? `processed_at:>='${since}'` : `updated_at:>='${since}'`;
    let after = null, count = 0, pageSize = 25, lines = 50;
    do {
      let d;
      try {
        d = await gql(store, ORDERS_Q(lines), { first: pageSize, after, q });
      } catch (e) {
        if ((e.codes || []).includes('MAX_COST_EXCEEDED') && pageSize > 2) { pageSize = Math.max(2, Math.floor(pageSize / 2)); continue; }
        throw e;
      }
      for (const o of d.orders.nodes) { saveOrder(storeId, store.timezone, o); count++; }
      after = d.orders.pageInfo.hasNextPage ? d.orders.pageInfo.endCursor : null;
      setStatus(`syncing (${count} orders)`);
    } while (after);
    setStatus('ok', null, { last_sync: startedAt });
    return { orders: count };
  } catch (e) {
    console.error(`[sync] store ${storeId}:`, e.message);
    setStatus('error', e.message);
    return { error: e.message };
  } finally {
    running.delete(storeId);
  }
}

async function testConnection(store) {
  const d = await gql(store, '{ shop { name currencyCode ianaTimezone myshopifyDomain } }');
  return d.shop;
}

module.exports = { syncStore, testConnection, normDomain, gql, localDay, saveOrder };
