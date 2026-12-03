// Product stop rules (from google-ads-stop-rules.md) + advisory signals from the analyzer skills.
const { db, getRules } = require('./db');
const { convert, rateInfo } = require('./fx');

const r2 = v => (v == null || !isFinite(v) ? null : Math.round(v * 100) / 100);
const daysBetween = (a, b) => Math.round((new Date(b) - new Date(a)) / 86400_000) + 1;
const median = a => { if (!a.length) return null; const s = [...a].sort((x, y) => x - y); const m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };

function shopifyRevenueByKey(store, from, to, adsCurrency) {
  const map = new Map();
  let fxMissing = false;
  // An order belongs to one day, so per-day distinct order counts add up correctly.
  for (const [col, prefix] of [['product_id', 'p:'], ['LOWER(sku)', 's:']]) {
    const rows = db.prepare(`SELECT ${col} k, day, SUM(total_sales) rev, COUNT(DISTINCT order_id) orders, SUM(qty) units
      FROM order_lines WHERE store_id=? AND day BETWEEN ? AND ? AND ${col} IS NOT NULL GROUP BY ${col}, day`).all(store.id, from, to);
    for (const r of rows) {
      let conv = convert(r.rev, store.currency, adsCurrency, r.day);
      if (conv == null) { fxMissing = true; conv = r.rev; }
      const key = prefix + r.k;
      if (!map.has(key)) map.set(key, { rev: 0, rev_shop: 0, orders: 0, units: 0 });
      const m = map.get(key); m.rev += conv; m.rev_shop += r.rev; m.orders += r.orders; m.units += r.units;
    }
  }
  const refunds = db.prepare(`SELECT product_id, LOWER(sku) sku, SUM(amount) amt, SUM(qty) qty FROM refund_lines
    WHERE store_id=? AND day BETWEEN ? AND ? GROUP BY product_id, LOWER(sku)`).all(store.id, from, to);
  const refundMap = new Map();
  for (const r of refunds) {
    if (r.product_id) refundMap.set(`p:${r.product_id}`, r);
    if (r.sku) refundMap.set(`s:${r.sku}`, r);
  }
  return { map, refundMap, fxMissing };
}

function analyze(uploadId) {
  const rules = getRules();
  const up = db.prepare('SELECT * FROM ads_uploads WHERE id=?').get(uploadId);
  if (!up || up.kind !== 'products') throw new Error('Not a product report upload');
  const store = db.prepare('SELECT * FROM stores WHERE id=?').get(up.store_id);
  if (!store) throw new Error('Store not found');
  const adsCur = up.currency || store.ads_currency || 'USD';
  const checks = [];
  const add = (level, title, detail) => checks.push({ level, title, detail });

  if (!up.date_from || !up.date_to) {
    add('error', 'Date range unknown', 'The ads report has no date range (or it is "All time"). Re-export with a fixed date range, or set it on the upload.');
  }
  const from = up.date_from || '1970-01-01', to = up.date_to || '2999-12-31';
  const periodDays = up.date_from ? daysBetween(from, to) : null;

  // Check: Shopify data covers the full ads period (the API makes the periods identical when synced).
  const cover = db.prepare('SELECT MIN(day) mn, MAX(day) mx, COUNT(*) n FROM orders WHERE store_id=?').get(store.id);
  const backfillStart = store.last_sync ? new Date(new Date(store.last_sync) - (store.backfill_days || 120) * 86400_000).toISOString().slice(0, 10) : null;
  if (!store.last_sync) add('error', 'Store not synced yet', 'Run a sync for this store before trusting the results.');
  else if (up.date_from && backfillStart && from < backfillStart) {
    add('warn', 'Shopify history shorter than the ads period', `Orders are synced from about ${backfillStart}, but the ads report starts ${from}. The list is too harsh: only exclude products that Google also shows with 0 conversions. Increase "backfill days" for this store and run a full sync.`);
  } else add('ok', 'Same dates', `Shopify revenue is computed for exactly ${from} → ${to} (${periodDays} days, store timezone ${store.timezone || '?'}).`);

  const adsRows = db.prepare('SELECT * FROM ads_products WHERE upload_id=?').all(uploadId);
  const groups = new Map();
  for (const r of adsRows) {
    if (!groups.has(r.product_key)) groups.set(r.product_key, { key: r.product_key, title: r.title, items: new Set(), markets: new Set(), impressions: 0, clicks: 0, cost: 0, conversions: 0, conv_value: 0 });
    const g = groups.get(r.product_key);
    g.items.add(r.item_id); if (r.market) g.markets.add(r.market);
    if (!g.title && r.title) g.title = r.title;
    for (const k of ['impressions', 'clicks', 'cost', 'conversions', 'conv_value']) g[k] += r[k] || 0;
  }

  // Check: same store (product IDs inside item IDs exist in this Shopify store).
  const shopifyKeys = [...groups.keys()].filter(k => k.startsWith('p:'));
  const skuKeys = [...groups.keys()].filter(k => k.startsWith('s:'));
  const prodTitles = new Map(db.prepare('SELECT id, title FROM products WHERE store_id=?').all(store.id).map(p => [p.id, p.title]));
  if (shopifyKeys.length) {
    const found = shopifyKeys.filter(k => prodTitles.has(k.slice(2))).length;
    const pct = found / shopifyKeys.length;
    if (pct < 0.2) add('error', 'Different store?', `Only ${found} of ${shopifyKeys.length} product IDs in the ads report exist in ${store.name}. The files are probably from different stores. Results are not reliable.`);
    else add(pct < 0.8 ? 'warn' : 'ok', 'Same store', `${found} of ${shopifyKeys.length} advertised products exist in ${store.name} (${Math.round(pct * 100)}%). ${pct < 0.8 ? 'Missing ones may be deleted products.' : ''}`);
    const countries = new Set(adsRows.map(r => (r.item_id.match(/^shopify_([a-z]{2})_/) || [])[1]).filter(Boolean));
    if (store.item_country && countries.size && !countries.has(store.item_country)) add('warn', 'Item ID country differs', `Item IDs use ${[...countries].join(', ')}, store is set to ${store.item_country}.`);
  }
  if (skuKeys.length) add('info', 'SKU-based feed', `${skuKeys.length} item IDs are SKUs, matched to Shopify order lines by SKU.`);

  const { map: rev, refundMap, fxMissing } = shopifyRevenueByKey(store, from, to, adsCur);
  if (fxMissing) add('error', 'Exchange rate missing', `No ${store.currency}→${adsCur} rate available; revenue was not converted.`);

  // Check: currency (Google conv. value ÷ Shopify revenue on 1 conversion / 1 order products).
  const ratios = [];
  for (const g of groups.values()) {
    const s = rev.get(g.key);
    if (s && s.orders === 1 && Math.round(g.conversions) === 1 && g.conv_value > 0 && s.rev_shop > 0) ratios.push(g.conv_value / s.rev_shop);
  }
  const fxUsed = rateInfo(store.currency, adsCur, to);
  const medRatio = median(ratios);
  if (store.currency === adsCur) {
    add(medRatio && Math.abs(medRatio - 1) > 0.08 ? 'warn' : 'ok', 'Same currency', `Shopify and ads both in ${adsCur}.${medRatio ? ` Conv. value ÷ Shopify revenue on ${ratios.length} single-order products: ${medRatio.toFixed(3)}.` : ''}${medRatio && Math.abs(medRatio - 1) > 0.08 ? ' The ratio is not ≈1.00: check the Google conversion value currency.' : ''}`);
  } else {
    add('ok', 'Currency converted', `Shopify ${store.currency} converted to ${adsCur} with daily ECB rates (≈${fxUsed} at period end).${medRatio ? ` Cross-check: Google conv. value ÷ Shopify revenue = ${medRatio.toFixed(3)} on ${ratios.length} products.` : ''}`);
  }

  // Previously excluded items (from earlier runs, marked as applied).
  const excluded = new Map(db.prepare('SELECT item_id, excluded_at FROM exclusions WHERE store_id=?').all(store.id).map(e => [e.item_id, e.excluded_at]));

  // Account click -> order rate for the P(0) advisory (thalesholleben/skill-google-ads, low-volume gate B).
  let totClicks = 0, totOrders = 0;
  for (const g of groups.values()) { totClicks += g.clicks; const s = rev.get(g.key); if (s && g.cost > 0) totOrders += s.orders; }
  const p = totClicks > 0 ? Math.min(0.5, Math.max(0.001, totOrders / totClicks)) : 0.01;
  const minClicksP05 = Math.ceil(Math.log(0.05) / Math.log(1 - p));
  const breakEven = store.margin_pct ? 100 / store.margin_pct : null;

  const products = [];
  for (const g of groups.values()) {
    const s = rev.get(g.key) || { rev: 0, rev_shop: 0, orders: 0, units: 0 };
    const rf = refundMap.get(g.key);
    const ctr = g.impressions > 0 ? (g.clicks / g.impressions) * 100 : 0;
    const cpc = g.clicks > 0 ? g.cost / g.clicks : 0;
    const roas = g.cost > 0 ? s.rev / g.cost : null;
    const googleRoas = g.cost > 0 ? g.conv_value / g.cost : null;
    const hasSales = s.orders > 0;
    const reasons = [], flags = [];
    let status;
    if (g.cost <= 0) status = 'No spend';
    else if (!hasSales) {
      if (g.clicks > rules.zero_clicks) reasons.push(`Many clicks (${g.clicks} > ${rules.zero_clicks})`);
      if (g.impressions > rules.zero_impr && ctr < rules.zero_ctr) reasons.push(`Low CTR (${ctr.toFixed(2)}% < ${rules.zero_ctr}% on ${Math.round(g.impressions)} impr.)`);
      if (g.cost > rules.zero_spend) reasons.push(`High spend (${g.cost.toFixed(2)} > ${rules.zero_spend})`);
      if (cpc > rules.zero_cpc && g.clicks > rules.zero_cpc_clicks) reasons.push(`High CPC (${cpc.toFixed(2)} > ${rules.zero_cpc}, ${g.clicks} clicks)`);
      status = reasons.length ? 'STOP: 0 sales' : 'Testing';
    } else {
      if (roas < rules.min_roas) { status = 'STOP: Low ROAS'; reasons.push(`ROAS ${roas.toFixed(2)} < ${rules.min_roas}`); }
      else status = 'OK';
    }

    if (status === 'STOP: 0 sales' && g.conversions > 0) flags.push('Google shows a sale, Shopify does not: check sister listing before excluding');
    // Only meaningful when the report period starts after the exclusion was recorded.
    const prevEx = up.date_from ? [...g.items].filter(i => excluded.has(i) && String(excluded.get(i)).slice(0, 10) < up.date_from) : [];
    if (prevEx.length && g.cost > 0) flags.push(`Still spending after exclusion recorded ${String(excluded.get(prevEx[0])).slice(0, 10)}: exclusion not applied in Google Ads`);
    if (status === 'OK' && cpc > rules.ok_high_cpc) flags.push(`High CPC ${cpc.toFixed(2)}: lower the bid, don't stop`);
    if (status === 'STOP: Low ROAS' && roas >= rules.close_roas && s.orders >= rules.close_orders) flags.push(`Close to ${rules.min_roas} with ${s.orders} orders: try a bid cut first`);

    // Advisory signals (never change the status).
    let p0 = null, evidence = null;
    if (!hasSales && g.clicks > 0) {
      p0 = Math.pow(1 - p, g.clicks);
      evidence = p0 < 0.05 ? 'strong' : p0 < 0.3 ? 'moderate' : 'weak';
    }
    let tier = null;
    if (g.cost > 0) {
      if (!hasSales) tier = g.clicks >= minClicksP05 ? 'Dead' : 'Unproven';
      else if (breakEven) tier = roas > 2 * breakEven ? 'Star' : roas >= breakEven ? 'Core' : 'Drain';
      else tier = roas >= 2 * rules.min_roas ? 'Star' : roas >= rules.min_roas ? 'Core' : 'Drain';
    }

    const pid = g.key.startsWith('p:') ? g.key.slice(2) : null;
    products.push({
      key: g.key, product_id: pid, title: (pid && prodTitles.get(pid)) || g.title || g.key.slice(2),
      item_ids: [...g.items], markets: [...g.markets],
      impressions: Math.round(g.impressions), clicks: Math.round(g.clicks), ctr: r2(ctr), cost: r2(g.cost), cpc: r2(cpc),
      conversions: r2(g.conversions), conv_value: r2(g.conv_value), google_roas: r2(googleRoas),
      orders: s.orders, units: s.units, revenue: r2(s.rev), revenue_shop: r2(s.rev_shop),
      refunds_shop: r2(rf?.amt || 0), refund_units: rf?.qty || 0,
      roas: r2(roas), status, reasons, flags, p0: p0 == null ? null : Math.round(p0 * 1000) / 1000, evidence, tier,
    });
  }
  products.sort((a, b) => b.cost - a.cost);

  const spend = products.reduce((s, x) => s + x.cost, 0);
  const revenue = products.reduce((s, x) => s + x.revenue, 0);
  const gValue = products.reduce((s, x) => s + x.conv_value, 0);
  const stops = products.filter(x => x.status.startsWith('STOP'));
  const stopSpend = stops.reduce((s, x) => s + x.cost, 0);
  const stopRevenue = stops.reduce((s, x) => s + x.revenue, 0);
  const byStatus = {};
  for (const x of products) byStatus[x.status] = (byStatus[x.status] || 0) + 1;

  // Tracking cross-check (gads-claude-skills ecommerce audit: Google vs store within 10-15%).
  if (revenue > 0) {
    const diff = (gValue - revenue) / revenue;
    if (gValue === 0) add('error', 'Google shows 0 conversion value', 'Conversion tracking is likely broken: Google bidding is optimising blind.');
    else if (Math.abs(diff) > 0.15) add('warn', 'Google vs Shopify revenue differ', `Google conv. value ${gValue.toFixed(0)} vs Shopify ${revenue.toFixed(0)} ${adsCur} (${diff > 0 ? '+' : ''}${(diff * 100).toFixed(0)}%). Over 15% apart: check attribution / conversion tag.`);
    else add('ok', 'Tracking roughly matches', `Google conv. value is within ${(Math.abs(diff) * 100).toFixed(0)}% of Shopify revenue.`);
  }

  const insights = [];
  if (stops.length) insights.push(`Excluding ${stops.length} products removes ${stopSpend.toFixed(2)} ${adsCur} of spend (${spend ? ((stopSpend / spend) * 100).toFixed(0) : 0}% of total) that returned ${stopRevenue.toFixed(2)} ${adsCur}.` + (periodDays ? ` That is ≈${((stopSpend / periodDays) * 30).toFixed(0)} ${adsCur}/month if the pattern holds.` : ''));
  const weak = stops.filter(x => x.evidence === 'weak');
  if (weak.length) insights.push(`${weak.length} zero-sales STOPs have weak statistical evidence (P(0) ≥ 30% at this account's ${(p * 100).toFixed(1)}% click→order rate; ≈${minClicksP05} clicks needed for 95% confidence). Your rules still stop them on spend/CPC: that's a budget decision, not proof the product can't sell.`);
  const stars = products.filter(x => x.tier === 'Star' && x.orders >= 3);
  if (stars.length) insights.push(`${stars.length} Star products (ROAS > 2× ${breakEven ? 'break-even ' + breakEven.toFixed(2) : 'target'}, 3+ orders): candidates for more budget / a separate campaign with its own ROAS target. Top: ${stars.slice(0, 3).map(s => s.title.slice(0, 40)).join('; ')}.`);
  if (!breakEven) insights.push('Set a gross margin % on this store to judge products against break-even ROAS (1 ÷ margin), not just the 1.8 rule.');
  else if (breakEven > rules.min_roas) insights.push(`Break-even ROAS for this store is ${breakEven.toFixed(2)}, above your ${rules.min_roas} stop line: products between ${rules.min_roas} and ${breakEven.toFixed(2)} are "OK" but lose money after product costs.`);

  return {
    upload: up, store: { id: store.id, name: store.name, currency: store.currency, margin_pct: store.margin_pct },
    ads_currency: adsCur, period: { from: up.date_from, to: up.date_to, days: periodDays }, rules,
    summary: {
      products: products.length, spend: r2(spend), revenue: r2(revenue), roas: r2(spend ? revenue / spend : null),
      google_conv_value: r2(gValue), google_roas: r2(spend ? gValue / spend : null),
      stop_count: stops.length, stop_spend: r2(stopSpend), stop_revenue: r2(stopRevenue), by_status: byStatus,
      exclude_item_ids: stops.reduce((n, x) => n + x.item_ids.length, 0),
      click_to_order_rate: Math.round(p * 10000) / 100, min_clicks_95: minClicksP05, break_even_roas: breakEven ? r2(breakEven) : null,
    },
    checks, insights, products,
  };
}

module.exports = { analyze };
