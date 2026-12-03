// Shopify Analytics "Total sales over time" (or Sales by product) CSV export.
const { parse } = require('csv-parse/sync');
const { toNum, parseDate, parseMonth } = require('./ads');

const COL = {
  day: ['day', 'date'], week: ['week'], month: ['month'],
  product_id: ['product id', 'product_id'], sku: ['product variant sku', 'variant sku', 'sku'], title: ['product title', 'product', 'product_title'],
  orders: ['orders', 'orders_count'], gross: ['gross sales', 'gross_sales'], discounts: ['discounts'],
  reversals: ['sales reversals', 'returns', 'sales_reversals'], net: ['net sales', 'net_sales'],
  shipping: ['shipping charges', 'shipping', 'shipping_charges'], taxes: ['taxes'], total_sales: ['total sales', 'total_sales'],
};

function isShopifyCsv(text) {
  const head = text.split(/\r?\n/).slice(0, 3).join(' ').toLowerCase();
  return /total[ _]sales|gross[ _]sales|net[ _]sales/.test(head) && !/(^|[",\t])cost([",\t]|$)/.test(head);
}

function datesFromName(name) {
  const m = String(name || '').match(/(\d{4}-\d{2}-\d{2}).*?(\d{4}-\d{2}-\d{2})/);
  return m ? { from: m[1], to: m[2] } : null;
}

function parseShopifyCsv(text, filename) {
  const delimiter = (text.split(/\r?\n/)[0].match(/\t/g) || []).length > 1 ? '\t' : ',';
  const rows = parse(text, { delimiter, relax_column_count: true, skip_empty_lines: true, bom: true });
  const hi = rows.findIndex(r => r.some(c => /^(total[ _]sales|gross[ _]sales|net[ _]sales)$/i.test(String(c).trim())));
  if (hi < 0) throw new Error('Not a Shopify sales export (no "Total sales" column).');
  const h = rows[hi].map(x => String(x).trim().toLowerCase());
  const idx = Object.fromEntries(Object.entries(COL).map(([k, names]) => [k, names.map(n => h.indexOf(n)).find(i => i >= 0) ?? -1]));
  if (idx.total_sales < 0) throw new Error('The Shopify export needs the "Total sales" column.');
  const grain = idx.day >= 0 ? 'day' : idx.week >= 0 ? 'week' : idx.month >= 0 ? 'month' : 'period';
  const byProduct = idx.product_id >= 0 || idx.sku >= 0 || idx.title >= 0;
  const out = [];
  for (const r of rows.slice(hi + 1)) {
    const g = k => (idx[k] >= 0 ? r[idx[k]] : undefined);
    let day = null;
    if (grain !== 'period') {
      const raw = String(g(grain) || '').trim();
      if (!raw || /^total/i.test(raw)) continue;
      day = grain === 'month' ? parseMonth(raw) : parseDate(raw);
      if (!day) continue;
    } else if (/^total/i.test(String(r[0] || '').trim())) continue;
    const pid = idx.product_id >= 0 ? String(g('product_id') || '').replace(/\D/g, '') || null : null;
    const sku = idx.sku >= 0 ? (String(g('sku') || '').trim() || null) : null;
    const title = idx.title >= 0 ? (String(g('title') || '').trim() || null) : null;
    if (byProduct && !pid && !sku && !title) continue; // unattributed rows (shipping, deleted products) are left out
    out.push({
      day, product_id: pid, sku, title: byProduct ? (title || pid || sku) : null,
      orders: toNum(g('orders')), gross: toNum(g('gross')), discounts: toNum(g('discounts')), reversals: toNum(g('reversals')),
      net: toNum(g('net')), shipping: toNum(g('shipping')), taxes: toNum(g('taxes')), total_sales: toNum(g('total_sales')),
    });
  }
  // Shopify shows reversals/discounts as negative numbers; normalise in case an export has them positive
  for (const x of out) { if (x.reversals > 0) x.reversals = -x.reversals; if (x.discounts > 0) x.discounts = -x.discounts; }
  let range = datesFromName(filename);
  if (!range && grain !== 'period' && out.length) {
    const ds = out.map(x => x.day).sort();
    let to = ds[ds.length - 1];
    if (grain === 'month') { const d = new Date(to + 'T00:00:00Z'); to = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).toISOString().slice(0, 10); }
    range = { from: ds[0], to };
  }
  return { kind: byProduct ? 'shopify_products' : 'shopify_sales', grain, rows: out, range: range || { from: null, to: null } };
}

module.exports = { isShopifyCsv, parseShopifyCsv };
