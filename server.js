const express = require('express');
const path = require('path');
const cron = require('node-cron');
const { db, getRules, setRules } = require('./lib/db');
const { encrypt, sign, verify, safeEqual } = require('./lib/crypto');
const shopify = require('./lib/shopify');
const flowmail = require('./lib/flowmail');
const fx = require('./lib/fx');
const { parseAdsCsv } = require('./lib/ads');
const { analyze } = require('./lib/rules');
const { buildWorkbook } = require('./lib/export');

const app = express();
app.set('trust proxy', 1);
app.use(express.json({ limit: '60mb' }));

const PASSWORD = process.env.APP_PASSWORD;
if (!PASSWORD) console.warn('[security] APP_PASSWORD is not set: login is impossible until you set it.');

// ---------- auth ----------
function cookies(req) {
  return Object.fromEntries((req.headers.cookie || '').split(';').map(c => c.trim().split('=')).filter(p => p[0]).map(([k, ...v]) => [k, decodeURIComponent(v.join('='))]));
}
function authed(req) {
  const v = verify(cookies(req).ab_session);
  if (!v) return false;
  const exp = Number(v.split(':')[1]);
  return exp > Date.now();
}
const attempts = new Map();
app.post('/api/login', (req, res) => {
  const ip = req.ip;
  const a = attempts.get(ip) || { n: 0, t: Date.now() };
  if (Date.now() - a.t > 15 * 60_000) { a.n = 0; a.t = Date.now(); }
  if (a.n >= 10) return res.status(429).json({ error: 'Too many attempts, try again in 15 minutes.' });
  if (!PASSWORD || !safeEqual(req.body?.password || '', PASSWORD)) {
    a.n++; attempts.set(ip, a);
    return res.status(401).json({ error: 'Wrong password' });
  }
  attempts.delete(ip);
  const exp = Date.now() + 30 * 86400_000;
  res.setHeader('Set-Cookie', `ab_session=${encodeURIComponent(sign(`u:${exp}`))}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${30 * 86400}${req.secure ? '; Secure' : ''}`);
  res.json({ ok: true });
});
app.post('/api/logout', (req, res) => {
  res.setHeader('Set-Cookie', 'ab_session=; Path=/; Max-Age=0');
  res.json({ ok: true });
});
app.get('/login', (req, res) => res.sendFile(path.join(__dirname, 'public', 'login.html')));
app.get('/healthz', (req, res) => res.send('ok'));
app.use((req, res, next) => {
  if (authed(req)) return next();
  if (req.path.startsWith('/api/')) return res.status(401).json({ error: 'Not logged in' });
  if (req.path === '/' || req.path.endsWith('.html')) return res.redirect('/login');
  next();
});
app.get('/vendor/chart.umd.js', (req, res) => res.sendFile(path.join(__dirname, 'node_modules', 'chart.js', 'dist', 'chart.umd.js')));
app.use(express.static(path.join(__dirname, 'public')));

const wrap = fn => (req, res) => Promise.resolve(fn(req, res)).catch(e => { console.error(e); res.status(400).json({ error: e.message }); });
const todayIso = () => new Date().toISOString().slice(0, 10);
const r2 = v => Math.round((v || 0) * 100) / 100;

// ---------- stores ----------
const publicStore = s => ({
  id: s.id, name: s.name, domain: s.domain, auth_type: s.auth_type, flowmail_id: s.flowmail_id, currency: s.currency, timezone: s.timezone,
  item_country: s.item_country, ads_currency: s.ads_currency, margin_pct: s.margin_pct, backfill_days: s.backfill_days,
  last_sync: s.last_sync, sync_status: s.sync_status, sync_error: s.sync_error,
  orders: db.prepare('SELECT COUNT(*) n, MIN(day) mn, MAX(day) mx FROM orders WHERE store_id=?').get(s.id),
});
app.get('/api/stores', (req, res) => res.json(db.prepare('SELECT * FROM stores ORDER BY name').all().map(publicStore)));

app.post('/api/stores', wrap(async (req, res) => {
  const b = req.body || {};
  const domain = shopify.normDomain(b.domain);
  if (!b.name || !domain) throw new Error('Name and myshopify domain are required');
  const auth_type = b.auth_type === 'client' ? 'client' : 'token';
  const row = {
    name: b.name.trim(), domain, auth_type,
    enc_token: auth_type === 'token' ? encrypt(b.token?.trim()) : null,
    enc_client_id: auth_type === 'client' ? encrypt(b.client_id?.trim()) : null,
    enc_client_secret: auth_type === 'client' ? encrypt(b.client_secret?.trim()) : null,
    item_country: (b.item_country || '').trim().toLowerCase() || null,
    ads_currency: (b.ads_currency || 'USD').toUpperCase(),
    margin_pct: b.margin_pct ? Number(b.margin_pct) : null,
    backfill_days: Number(b.backfill_days) || 120,
  };
  if (auth_type === 'token' && !b.token) throw new Error('Admin API access token is required');
  if (auth_type === 'client' && (!b.client_id || !b.client_secret)) throw new Error('Client ID and client secret are required');
  // Test before saving
  const shop = await shopify.testConnection({ id: -Date.now(), ...row });
  const info = db.prepare(`INSERT INTO stores(name,domain,auth_type,enc_token,enc_client_id,enc_client_secret,item_country,ads_currency,margin_pct,backfill_days,currency,timezone)
    VALUES(@name,@domain,@auth_type,@enc_token,@enc_client_id,@enc_client_secret,@item_country,@ads_currency,@margin_pct,@backfill_days,@currency,@timezone)`)
    .run({ ...row, currency: shop.currencyCode, timezone: shop.ianaTimezone });
  shopify.syncStore(info.lastInsertRowid, { full: true });
  res.json({ id: info.lastInsertRowid, shop });
}));

// ---------- flowmail: reuse its store connections ----------
app.get('/api/flowmail/stores', wrap(async (req, res) => {
  if (!flowmail.enabled()) return res.json({ enabled: false, stores: [] });
  const imported = new Map(db.prepare('SELECT id, flowmail_id FROM stores WHERE flowmail_id IS NOT NULL').all().map(s => [s.flowmail_id, s.id]));
  const stores = (await flowmail.listStores()).map(s => ({ ...s, imported: imported.has(s.id) }));
  res.json({ enabled: true, stores });
}));
app.post('/api/flowmail/import', wrap(async (req, res) => {
  const want = new Set(req.body?.ids || []);
  const all = await flowmail.listStores();
  const results = [];
  for (const f of all) {
    if (want.size ? !want.has(f.id) : f.status === 'uninstalled') continue;
    if (!f.has_orders) { results.push({ name: f.name, error: 'flowmail token has no read_orders scope' }); continue; }
    const domain = shopify.normDomain(f.shop_domain);
    const existing = db.prepare('SELECT id FROM stores WHERE domain=?').get(domain);
    try {
      const probe = { id: -1, domain, auth_type: 'flowmail', flowmail_id: f.id };
      const shop = await shopify.testConnection(probe);
      let id;
      if (existing) {
        db.prepare("UPDATE stores SET auth_type='flowmail', flowmail_id=?, currency=?, timezone=? WHERE id=?").run(f.id, shop.currencyCode, shop.ianaTimezone, existing.id);
        id = existing.id;
      } else {
        id = db.prepare(`INSERT INTO stores(name,domain,auth_type,flowmail_id,currency,timezone,ads_currency,backfill_days) VALUES(?,?,'flowmail',?,?,?,'USD',?)`)
          .run(f.name || shop.name, domain, f.id, shop.currencyCode, shop.ianaTimezone, f.has_all_orders ? 120 : 60).lastInsertRowid;
      }
      results.push({ name: f.name, id, currency: shop.currencyCode, history_days: f.has_all_orders ? 120 : 60 });
      shopify.syncStore(id, { full: !existing });
    } catch (e) { results.push({ name: f.name, error: e.message }); }
  }
  res.json({ results });
}));

app.patch('/api/stores/:id', wrap(async (req, res) => {
  const b = req.body || {}, id = Number(req.params.id);
  const s = db.prepare('SELECT * FROM stores WHERE id=?').get(id);
  if (!s) throw new Error('Store not found');
  const upd = {
    name: b.name ?? s.name, item_country: b.item_country !== undefined ? (b.item_country || null) : s.item_country,
    ads_currency: (b.ads_currency || s.ads_currency || 'USD').toUpperCase(),
    margin_pct: b.margin_pct !== undefined ? (b.margin_pct === '' || b.margin_pct == null ? null : Number(b.margin_pct)) : s.margin_pct,
    backfill_days: b.backfill_days ? Number(b.backfill_days) : s.backfill_days,
    enc_token: b.token ? encrypt(b.token.trim()) : s.enc_token,
    enc_client_id: b.client_id ? encrypt(b.client_id.trim()) : s.enc_client_id,
    enc_client_secret: b.client_secret ? encrypt(b.client_secret.trim()) : s.enc_client_secret,
    id,
  };
  db.prepare(`UPDATE stores SET name=@name,item_country=@item_country,ads_currency=@ads_currency,margin_pct=@margin_pct,backfill_days=@backfill_days,
    enc_token=@enc_token,enc_client_id=@enc_client_id,enc_client_secret=@enc_client_secret WHERE id=@id`).run(upd);
  res.json(publicStore(db.prepare('SELECT * FROM stores WHERE id=?').get(id)));
}));

app.delete('/api/stores/:id', wrap(async (req, res) => {
  const id = Number(req.params.id);
  db.transaction(() => {
    for (const t of ['orders', 'order_lines', 'refunds', 'refund_lines', 'products', 'exclusions', 'ads_daily']) db.prepare(`DELETE FROM ${t} WHERE store_id=?`).run(id);
    db.prepare('DELETE FROM ads_products WHERE upload_id IN (SELECT id FROM ads_uploads WHERE store_id=?)').run(id);
    db.prepare('DELETE FROM ads_uploads WHERE store_id=?').run(id);
    db.prepare('DELETE FROM stores WHERE id=?').run(id);
  })();
  res.json({ ok: true });
}));

app.post('/api/stores/:id/sync', wrap(async (req, res) => {
  shopify.syncStore(Number(req.params.id), { full: req.query.full === '1' });
  res.json({ started: true });
}));
app.post('/api/sync-all', wrap(async (req, res) => {
  syncAll();
  res.json({ started: true });
}));

// ---------- dashboard ----------
function eachDay(from, to) {
  const out = []; let d = new Date(from + 'T00:00:00Z'); const end = new Date(to + 'T00:00:00Z');
  while (d <= end && out.length < 1000) { out.push(d.toISOString().slice(0, 10)); d = new Date(d.getTime() + 86400_000); }
  return out;
}

app.get('/api/overview', wrap(async (req, res) => {
  const to = req.query.to || todayIso();
  const from = req.query.from || new Date(Date.now() - 29 * 86400_000).toISOString().slice(0, 10);
  const cur = (req.query.currency || getRules().display_currency || 'EUR').toUpperCase();
  const days = eachDay(from, to);
  const stores = db.prepare('SELECT * FROM stores ORDER BY name').all();
  const daily = Object.fromEntries(days.map(d => [d, { day: d, total_sales: 0, refunds: 0, orders: 0, spend: 0 }]));
  const byStore = [];
  const totals = { orders: 0, gross: 0, discounts: 0, shipping: 0, taxes: 0, total_sales: 0, refunds: 0, refunded_shipping: 0, spend: 0, cancelled: 0 };
  let fxMissing = new Set();
  const cv = (amt, from_, day) => { const v = fx.convert(amt, from_, cur, day); if (v == null) { fxMissing.add(from_); return amt; } return v; };

  for (const s of stores) {
    const st = { id: s.id, name: s.name, currency: s.currency, orders: 0, gross: 0, discounts: 0, shipping: 0, taxes: 0, total_sales: 0, refunds: 0, refunded_shipping: 0, spend: 0, cancelled: 0, last_sync: s.last_sync, sync_status: s.sync_status, daily: {} };
    for (const o of db.prepare(`SELECT day, COUNT(*) n, SUM(cancelled) c, SUM(gross) g, SUM(discounts) d, SUM(shipping) sh, SUM(taxes) tx, SUM(total_sales) ts
      FROM orders WHERE store_id=? AND day BETWEEN ? AND ? GROUP BY day`).all(s.id, from, to)) {
      st.orders += o.n; st.cancelled += o.c; st.gross += cv(o.g, s.currency, o.day); st.discounts += cv(o.d, s.currency, o.day);
      st.shipping += cv(o.sh, s.currency, o.day); st.taxes += cv(o.tx, s.currency, o.day);
      const ts = cv(o.ts, s.currency, o.day); st.total_sales += ts;
      if (daily[o.day]) { daily[o.day].total_sales += ts; daily[o.day].orders += o.n; }
      st.daily[o.day] = (st.daily[o.day] || 0) + ts;
    }
    for (const r of db.prepare('SELECT day, SUM(total) t, SUM(shipping) sh FROM refunds WHERE store_id=? AND day BETWEEN ? AND ? GROUP BY day').all(s.id, from, to)) {
      const t = cv(r.t, s.currency, r.day); st.refunds += t; st.refunded_shipping += cv(r.sh, s.currency, r.day);
      if (daily[r.day]) daily[r.day].refunds += t;
    }
    for (const a of db.prepare(`SELECT d.day, SUM(d.cost) cost, u.currency cur FROM ads_daily d JOIN ads_uploads u ON u.id=d.upload_id
      WHERE d.store_id=? AND d.day BETWEEN ? AND ? GROUP BY d.day, u.currency`).all(s.id, from, to)) {
      const c = cv(a.cost, a.cur || s.ads_currency || 'USD', a.day); st.spend += c;
      if (daily[a.day]) daily[a.day].spend += c;
    }
    st.net = st.total_sales - st.refunds;
    st.aov = st.orders ? st.total_sales / st.orders : 0;
    st.roas = st.spend ? st.total_sales / st.spend : null;
    for (const k of Object.keys(totals)) totals[k] += st[k];
    st.daily = days.map(d => r2(st.daily[d] || 0));
    for (const k of ['gross', 'discounts', 'shipping', 'taxes', 'total_sales', 'refunds', 'refunded_shipping', 'spend', 'net', 'aov']) st[k] = r2(st[k]);
    st.roas = st.roas == null ? null : r2(st.roas);
    byStore.push(st);
  }
  totals.net = totals.total_sales - totals.refunds;
  totals.aov = totals.orders ? totals.total_sales / totals.orders : 0;
  totals.roas = totals.spend ? totals.total_sales / totals.spend : null;
  for (const k of Object.keys(totals)) if (totals[k] != null) totals[k] = r2(totals[k]);
  // Previous period of equal length, for deltas
  const len = days.length;
  const pFrom = new Date(new Date(from) - len * 86400_000).toISOString().slice(0, 10);
  const pTo = new Date(new Date(from) - 86400_000).toISOString().slice(0, 10);
  let prevSales = 0, prevOrders = 0;
  for (const s of stores) for (const o of db.prepare('SELECT day, COUNT(*) n, SUM(total_sales) ts FROM orders WHERE store_id=? AND day BETWEEN ? AND ? GROUP BY day').all(s.id, pFrom, pTo)) {
    prevSales += cv(o.ts, s.currency, o.day); prevOrders += o.n;
  }
  const hasAds = db.prepare('SELECT COUNT(*) n FROM ads_daily WHERE day BETWEEN ? AND ?').get(from, to).n > 0;
  res.json({
    from, to, currency: cur, days, totals, prev: { from: pFrom, to: pTo, total_sales: r2(prevSales), orders: prevOrders },
    daily: Object.values(daily).map(d => ({ ...d, total_sales: r2(d.total_sales), refunds: r2(d.refunds), spend: r2(d.spend) })),
    stores: byStore, has_ads_daily: hasAds, fx_missing: [...fxMissing],
    fx: { USD: fx.rateInfo('EUR', 'USD', to) },
  });
}));

app.get('/api/products', wrap(async (req, res) => {
  const to = req.query.to || todayIso();
  const from = req.query.from || new Date(Date.now() - 29 * 86400_000).toISOString().slice(0, 10);
  const cur = (req.query.currency || 'EUR').toUpperCase();
  const storeFilter = req.query.store ? Number(req.query.store) : null;
  const stores = db.prepare('SELECT * FROM stores').all().filter(s => !storeFilter || s.id === storeFilter);
  const out = new Map();
  for (const s of stores) {
    const titles = new Map(db.prepare('SELECT id,title FROM products WHERE store_id=?').all(s.id).map(p => [p.id, p.title]));
    const get = (pid, title) => {
      const k = `${s.id}:${pid || title}`;
      if (!out.has(k)) out.set(k, { store_id: s.id, store: s.name, product_id: pid, title: titles.get(pid) || title, orders: 0, units: 0, gross: 0, discounts: 0, total_sales: 0, refunds: 0, refund_units: 0 });
      return out.get(k);
    };
    for (const r of db.prepare(`SELECT product_id, MAX(title) title, day, COUNT(DISTINCT order_id) n, SUM(qty) q, SUM(gross) g, SUM(discounts) d, SUM(total_sales) ts
      FROM order_lines WHERE store_id=? AND day BETWEEN ? AND ? GROUP BY product_id, day`).all(s.id, from, to)) {
      const p = get(r.product_id, r.title);
      const c = v => fx.convert(v, s.currency, cur, r.day) ?? v;
      p.orders += r.n; p.units += r.q; p.gross += c(r.g); p.discounts += c(r.d); p.total_sales += c(r.ts);
    }
    for (const r of db.prepare(`SELECT rl.product_id, MAX(ol.title) title, rl.day, SUM(rl.qty) q, SUM(rl.amount) a FROM refund_lines rl
      LEFT JOIN order_lines ol ON ol.store_id=rl.store_id AND ol.line_id=rl.line_id
      WHERE rl.store_id=? AND rl.day BETWEEN ? AND ? GROUP BY rl.product_id, rl.day`).all(s.id, from, to)) {
      const p = get(r.product_id, r.title || 'Unknown product');
      p.refunds += fx.convert(r.a, s.currency, cur, r.day) ?? r.a; p.refund_units += r.q;
    }
  }
  const rows = [...out.values()].map(p => ({
    ...p, gross: r2(p.gross), discounts: r2(p.discounts), total_sales: r2(p.total_sales), refunds: r2(p.refunds),
    net: r2(p.total_sales - p.refunds), refund_rate: p.total_sales ? r2((p.refunds / p.total_sales) * 100) : null,
  })).sort((a, b) => b.total_sales - a.total_sales);
  res.json({ from, to, currency: cur, rows });
}));

// ---------- Google Ads uploads ----------
app.post('/api/ads/upload', wrap(async (req, res) => {
  const b = req.body || {};
  const storeId = Number(b.store_id);
  const store = db.prepare('SELECT * FROM stores WHERE id=?').get(storeId);
  if (!store) throw new Error('Pick the store this Google Ads account advertises');
  const parsed = parseAdsCsv(Buffer.from(b.data_base64 || '', 'base64'));
  const currency = (b.currency || parsed.currency || store.ads_currency || 'USD').toUpperCase();
  const from = b.date_from || parsed.range.from, to = b.date_to || parsed.range.to;
  const label = (b.account_label || '').trim() || store.name;
  const id = db.transaction(() => {
    const info = db.prepare('INSERT INTO ads_uploads(store_id,account_label,kind,date_from,date_to,currency,filename,rows) VALUES(?,?,?,?,?,?,?,?)')
      .run(storeId, label, parsed.kind, from, to, currency, b.filename || '', parsed.rows.length);
    const uid = info.lastInsertRowid;
    if (parsed.kind === 'products') {
      const ins = db.prepare('INSERT INTO ads_products(upload_id,item_id,title,product_key,market,impressions,clicks,cost,conversions,conv_value) VALUES(?,?,?,?,?,?,?,?,?,?)');
      for (const r of parsed.rows) ins.run(uid, r.item_id, r.title, r.key, r.market, r.impressions, r.clicks, r.cost, r.conversions, r.conv_value);
    } else {
      // A newer daily export replaces older rows for the same store/account/day.
      const days = [...new Set(parsed.rows.map(r => r.day))];
      const del = db.prepare('DELETE FROM ads_daily WHERE store_id=? AND day=? AND upload_id IN (SELECT id FROM ads_uploads WHERE store_id=? AND account_label=?)');
      for (const d of days) del.run(storeId, d, storeId, label);
      const ins = db.prepare('INSERT INTO ads_daily(upload_id,store_id,day,campaign,cost,clicks,impressions,conversions,conv_value) VALUES(?,?,?,?,?,?,?,?,?)');
      for (const r of parsed.rows) ins.run(uid, storeId, r.day, r.campaign, r.cost, r.clicks, r.impressions, r.conversions, r.conv_value);
    }
    return uid;
  })();
  if (from) fx.refreshRates(from).catch(() => {});
  res.json({ id, kind: parsed.kind, rows: parsed.rows.length, range: { from, to, raw: parsed.range.raw, allTime: !!parsed.range.allTime }, currency });
}));

app.get('/api/ads/uploads', (req, res) => {
  res.json(db.prepare(`SELECT u.*, s.name store_name, (SELECT SUM(cost) FROM ads_products p WHERE p.upload_id=u.id) + 0 AS cost_p,
    (SELECT SUM(cost) FROM ads_daily d WHERE d.upload_id=u.id) + 0 AS cost_d
    FROM ads_uploads u LEFT JOIN stores s ON s.id=u.store_id ORDER BY u.id DESC`).all());
});
app.patch('/api/ads/uploads/:id', wrap(async (req, res) => {
  const b = req.body || {};
  const u = db.prepare('SELECT * FROM ads_uploads WHERE id=?').get(Number(req.params.id));
  if (!u) throw new Error('Upload not found');
  db.prepare('UPDATE ads_uploads SET date_from=?, date_to=?, currency=? WHERE id=?')
    .run(b.date_from || u.date_from, b.date_to || u.date_to, (b.currency || u.currency).toUpperCase(), u.id);
  res.json({ ok: true });
}));
app.delete('/api/ads/uploads/:id', wrap(async (req, res) => {
  const id = Number(req.params.id);
  db.transaction(() => {
    db.prepare('DELETE FROM ads_products WHERE upload_id=?').run(id);
    db.prepare('DELETE FROM ads_daily WHERE upload_id=?').run(id);
    db.prepare('DELETE FROM ads_uploads WHERE id=?').run(id);
  })();
  res.json({ ok: true });
}));

app.get('/api/ads/spend', wrap(async (req, res) => {
  const to = req.query.to || todayIso();
  const from = req.query.from || new Date(Date.now() - 29 * 86400_000).toISOString().slice(0, 10);
  const cur = (req.query.currency || 'EUR').toUpperCase();
  const days = eachDay(from, to);
  const stores = db.prepare('SELECT * FROM stores ORDER BY name').all();
  const lastDay = db.prepare('SELECT MAX(day) d FROM ads_daily').get().d;
  const l7to = lastDay && lastDay < to ? lastDay : to;
  const l7from = new Date(new Date(l7to) - 6 * 86400_000).toISOString().slice(0, 10);
  const daily = Object.fromEntries(days.map(d => [d, 0]));
  const perStore = [], campaigns = new Map();
  for (const s of stores) {
    let spend = 0, last7 = 0, clicks = 0, conv = 0, value = 0;
    for (const a of db.prepare(`SELECT d.day, d.campaign, SUM(d.cost) cost, SUM(d.clicks) clicks, SUM(d.conversions) conv, SUM(d.conv_value) val, u.currency cur
      FROM ads_daily d JOIN ads_uploads u ON u.id=d.upload_id WHERE d.store_id=? AND d.day BETWEEN ? AND ? GROUP BY d.day, d.campaign, u.currency`).all(s.id, l7from < from ? l7from : from, to)) {
      const c = fx.convert(a.cost, a.cur || 'USD', cur, a.day) ?? a.cost;
      if (a.day >= l7from && a.day <= l7to) last7 += c;
      if (a.day < from) continue;
      spend += c; clicks += a.clicks; conv += a.conv; value += fx.convert(a.val, a.cur || 'USD', cur, a.day) ?? a.val;
      daily[a.day] += c;
      if (a.campaign) {
        const k = `${s.name} · ${a.campaign}`;
        const cm = campaigns.get(k) || { store: s.name, campaign: a.campaign, spend: 0, conv: 0, value: 0, clicks: 0 };
        cm.spend += c; cm.conv += a.conv; cm.value += fx.convert(a.val, a.cur || 'USD', cur, a.day) ?? a.val; cm.clicks += a.clicks;
        campaigns.set(k, cm);
      }
    }
    perStore.push({ id: s.id, name: s.name, spend: r2(spend), last7: r2(last7), avg_daily: r2(spend / days.length), clicks, conversions: r2(conv), conv_value: r2(value) });
  }
  // Anomaly: day spend > 1.5x trailing 7-day average (gads anomaly-detection skill)
  const series = days.map(d => ({ day: d, spend: r2(daily[d]) }));
  const anomalies = [];
  series.forEach((p, i) => {
    if (i < 7) return;
    const avg = series.slice(i - 7, i).reduce((s, x) => s + x.spend, 0) / 7;
    if (avg > 5 && p.spend > avg * 1.5) anomalies.push({ day: p.day, spend: p.spend, avg7: r2(avg), pct: Math.round((p.spend / avg - 1) * 100) });
  });
  // Spend by product: latest product report per store
  const latest = db.prepare(`SELECT u.* FROM ads_uploads u WHERE kind='products' AND id IN (SELECT MAX(id) FROM ads_uploads WHERE kind='products' GROUP BY store_id)`).all();
  const products = [];
  for (const u of latest) {
    const s = stores.find(x => x.id === u.store_id);
    for (const p of db.prepare(`SELECT product_key, MAX(title) title, SUM(cost) cost, SUM(clicks) clicks, SUM(impressions) impr, SUM(conversions) conv, SUM(conv_value) val
      FROM ads_products WHERE upload_id=? GROUP BY product_key ORDER BY cost DESC LIMIT 200`).all(u.id)) {
      const c = v => fx.convert(v, u.currency || 'USD', cur, u.date_to || to) ?? v;
      products.push({ store: s?.name, upload_id: u.id, period: `${u.date_from} → ${u.date_to}`, key: p.product_key, title: p.title, cost: r2(c(p.cost)), clicks: p.clicks, impressions: p.impr, conversions: r2(p.conv), conv_value: r2(c(p.val)) });
    }
  }
  products.sort((a, b) => b.cost - a.cost);
  res.json({
    from, to, currency: cur, last7: { from: l7from, to: l7to }, series, stores: perStore,
    campaigns: [...campaigns.values()].map(c => ({ ...c, spend: r2(c.spend), value: r2(c.value), roas: c.spend ? r2(c.value / c.spend) : null })).sort((a, b) => b.spend - a.spend),
    anomalies, products: products.slice(0, 300),
    totals: { spend: r2(perStore.reduce((s, x) => s + x.spend, 0)), last7: r2(perStore.reduce((s, x) => s + x.last7, 0)) },
  });
}));

// ---------- stop-rules analysis ----------
app.get('/api/analysis/:id', wrap(async (req, res) => res.json(analyze(Number(req.params.id)))));
app.get('/api/analysis/:id/xlsx', wrap(async (req, res) => {
  const a = analyze(Number(req.params.id));
  const buf = await buildWorkbook(a);
  const name = `${a.store.name.replace(/[^\w\- ]+/g, '').trim().replace(/\s+/g, '_')}_stop_rules.xlsx`;
  res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  res.setHeader('Content-Disposition', `attachment; filename="${name}"`);
  res.send(Buffer.from(buf));
}));
app.post('/api/analysis/:id/mark-excluded', wrap(async (req, res) => {
  const a = analyze(Number(req.params.id));
  const ids = req.body?.item_ids?.length ? req.body.item_ids : a.products.filter(p => p.status.startsWith('STOP')).flatMap(p => p.item_ids);
  const ins = db.prepare("INSERT OR REPLACE INTO exclusions(store_id,item_id,excluded_at,upload_id) VALUES(?,?,datetime('now'),?)");
  db.transaction(() => { for (const i of ids) ins.run(a.store.id, i, a.upload.id); })();
  res.json({ marked: ids.length });
}));
app.get('/api/exclusions', (req, res) => res.json(db.prepare('SELECT e.*, s.name store FROM exclusions e JOIN stores s ON s.id=e.store_id ORDER BY excluded_at DESC').all()));
app.delete('/api/exclusions', wrap(async (req, res) => {
  db.prepare('DELETE FROM exclusions WHERE store_id=? AND item_id=?').run(Number(req.body.store_id), req.body.item_id);
  res.json({ ok: true });
}));

// ---------- settings ----------
app.get('/api/rules', (req, res) => res.json(getRules()));
app.put('/api/rules', (req, res) => res.json(setRules(req.body || {})));

// ---------- schedule ----------
async function syncAll() {
  for (const s of db.prepare('SELECT id FROM stores').all()) await shopify.syncStore(s.id);
}
cron.schedule(process.env.SYNC_CRON || '7 */2 * * *', () => syncAll().catch(e => console.error('[cron]', e)), { timezone: 'UTC' });
cron.schedule('20 16 * * *', () => fx.refreshRates().catch(e => console.error('[fx]', e.message)), { timezone: 'UTC' });

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => {
  console.log(`Ads Board on :${PORT}`);
  fx.refreshRates().catch(e => console.error('[fx] initial load failed:', e.message));
});
