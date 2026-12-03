// Shopify revenue per store/day from two sources:
//  1. API orders, complete only from stores.history_from (60-day limit without read_all_orders)
//  2. Imported Shopify "Total sales over time" CSVs (exact report numbers) for older periods
// Definitions:
//  total_before = total sales with refunds added back (the stop-rules revenue)
//  refunds      = sales reversals / refunds
//  total_after  = total_before - refunds  (= Shopify's "Total sales" report figure)
const { db } = require('./db');

const addDays = (d, n) => new Date(new Date(d + 'T00:00:00Z').getTime() + n * 86400_000).toISOString().slice(0, 10);
const nextMonth = d => { const x = new Date(d.slice(0, 7) + '-01T00:00:00Z'); return new Date(Date.UTC(x.getUTCFullYear(), x.getUTCMonth() + 1, 1)).toISOString().slice(0, 10); };

function apiStart(store) {
  if (store.history_from) return store.history_from;
  const r = db.prepare('SELECT MIN(day) d FROM orders WHERE store_id=?').get(store.id);
  return r.d || '9999-12-31';
}

// Store-level history rows (no product grouping)
function historyRows(store, from, to) {
  return db.prepare(`SELECT h.*, u.date_from, u.date_to FROM shopify_history h JOIN ads_uploads u ON u.id=h.upload_id
    WHERE h.store_id=? AND h.product_id IS NULL AND h.sku IS NULL AND h.title IS NULL AND h.day BETWEEN ? AND ? ORDER BY h.upload_id DESC`).all(store.id, from.slice(0, 7) + '-01', to);
}

// Returns { days: Map(day -> figures), apiFrom, coveredFrom, missing: [from,to] | null }
function dailyStore(store, from, to) {
  let apiFrom = apiStart(store);
  const days = new Map();
  const get = d => { if (!days.has(d)) days.set(d, { orders: 0, gross: 0, discounts: 0, shipping: 0, taxes: 0, total_before: 0, refunds: 0, source: '' }); return days.get(d); };
  let coveredFrom = null, csvEnd = null;
  if (from < apiFrom) {
    const rows = historyRows(store, from, addDays(apiFrom, -1));
    const seen = new Set();
    let csvFrom = null;
    for (const h of rows) {
      const key = `${h.grain}|${h.day}`;
      if (seen.has(key)) continue; seen.add(key); // newest upload wins
      if (h.day < from || h.day >= apiFrom) continue; // a month that starts before the range can't be split
      if (h.grain === 'month') apiFrom = apiFrom < nextMonth(h.day) ? nextMonth(h.day) : apiFrom; // CSV month covers the whole month
      const g = get(h.day);
      g.orders += h.orders; g.gross += h.gross; g.discounts += -h.discounts; g.shipping += h.shipping; g.taxes += h.taxes;
      g.total_before += h.total_sales - h.reversals; g.refunds += -h.reversals; g.source = 'csv';
      if (!csvFrom || h.day < csvFrom) csvFrom = h.day;
      const end = h.grain === 'month' ? addDays(nextMonth(h.day), -1) : h.day;
      if (!csvEnd || end > csvEnd) csvEnd = end;
    }
    coveredFrom = csvFrom;
  }
  for (const o of db.prepare('SELECT day, COUNT(*) n, SUM(gross) g, SUM(discounts) d, SUM(shipping) sh, SUM(taxes) tx, SUM(total_sales) ts FROM orders WHERE store_id=? AND day BETWEEN ? AND ? GROUP BY day')
    .all(store.id, from > apiFrom ? from : apiFrom, to)) {
    const g = get(o.day); g.orders += o.n; g.gross += o.g; g.discounts += o.d; g.shipping += o.sh; g.taxes += o.tx; g.total_before += o.ts; g.source = 'api';
  }
  for (const r of db.prepare('SELECT day, SUM(total) t FROM refunds WHERE store_id=? AND day BETWEEN ? AND ? GROUP BY day').all(store.id, from > apiFrom ? from : apiFrom, to)) get(r.day).refunds += r.t;
  if (!coveredFrom || coveredFrom > apiFrom) coveredFrom = apiFrom;
  if (coveredFrom < from) coveredFrom = from;
  // Gap: days before any coverage, or a hole between the CSV history and the API window
  let missing = null;
  const clampTo = d => (d > to ? to : d);
  if (coveredFrom > from) missing = [from, clampTo(addDays(coveredFrom, -1))];
  else if (csvEnd && addDays(csvEnd, 1) < apiFrom && addDays(csvEnd, 1) <= to) missing = [addDays(csvEnd, 1), clampTo(addDays(apiFrom, -1))];
  const covered = day => !(missing && day >= missing[0] && day <= missing[1]);
  return { days, apiFrom, coveredFrom, missing, covered };
}

// Product revenue rows for the stop rules / product spend: [{ k: 'p:<id>'|'s:<sku>', day, rev, orders, units }]
function productRows(store, from, to) {
  const apiFrom = apiStart(store);
  const out = [];
  let notes = [];
  let apiStartDay = from;
  if (from < apiFrom) {
    // Exact-period product export (rules doc input) covering the whole range wins
    const exact = db.prepare(`SELECT u.* FROM ads_uploads u WHERE u.store_id=? AND u.kind='shopify_products' AND u.date_from<=? AND u.date_to>=? ORDER BY (julianday(u.date_to)-julianday(u.date_from)) ASC, u.id DESC LIMIT 1`).get(store.id, from, to);
    if (exact && exact.date_from === from && exact.date_to === to) {
      for (const h of db.prepare('SELECT * FROM shopify_history WHERE upload_id=?').all(exact.id)) pushHist(out, h, from);
      return { rows: out, source: `Shopify CSV ${exact.date_from} → ${exact.date_to}`, missing: null };
    }
    // Month/day product rows before the API window
    const rows = db.prepare(`SELECT h.* FROM shopify_history h JOIN ads_uploads u ON u.id=h.upload_id WHERE h.store_id=? AND u.kind='shopify_products' AND h.grain IN ('day','month') AND h.day BETWEEN ? AND ? ORDER BY h.upload_id DESC`)
      .all(store.id, from.slice(0, 7) + '-01', addDays(apiFrom, -1));
    let csvEnd = null, csvStart = null; const seen = new Set();
    for (const h of rows) {
      const key = `${h.grain}|${h.day}|${h.product_id}|${h.sku}`; if (seen.has(key)) continue; seen.add(key);
      if (h.day < from) continue;
      pushHist(out, h, h.day);
      const end = h.grain === 'month' ? addDays(nextMonth(h.day), -1) : h.day;
      if (!csvEnd || end > csvEnd) csvEnd = end; if (!csvStart || h.day < csvStart) csvStart = h.day;
    }
    apiStartDay = csvEnd && addDays(csvEnd, 1) > apiFrom ? addDays(csvEnd, 1) : apiFrom;
    const coveredFrom = csvStart && csvStart <= from ? from : (csvStart || apiFrom);
    if (coveredFrom > from) notes = [from, addDays(coveredFrom, -1)];
  }
  for (const [col, pre] of [['product_id', 'p:'], ['LOWER(sku)', 's:']]) {
    for (const r of db.prepare(`SELECT ${col} k, day, SUM(total_sales) rev, COUNT(DISTINCT order_id) orders, SUM(qty) units FROM order_lines
      WHERE store_id=? AND day BETWEEN ? AND ? AND ${col} IS NOT NULL GROUP BY ${col}, day`).all(store.id, apiStartDay > from ? apiStartDay : from, to)) {
      out.push({ k: pre + r.k, day: r.day, rev: r.rev, orders: r.orders, units: r.units });
    }
  }
  return { rows: out, source: from < apiFrom ? 'Shopify CSV + API' : 'API', missing: notes.length ? notes : null };
}

function pushHist(out, h, day) {
  const rev = h.total_sales - h.reversals; // refunds added back
  const units = 0;
  if (h.product_id) out.push({ k: `p:${h.product_id}`, day, rev, orders: h.orders, units });
  if (h.sku) out.push({ k: `s:${String(h.sku).toLowerCase()}`, day, rev, orders: h.orders, units });
}

module.exports = { dailyStore, productRows, apiStart, addDays };
