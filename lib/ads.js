// Parse Google Ads CSV exports (product report, or any report segmented by Day).
const { parse } = require('csv-parse/sync');

const MONTHS = {
  jan: 1, january: 1, januar: 1, janvier: 1, feb: 2, february: 2, februar: 2, fevrier: 2, 'février': 2,
  mar: 3, march: 3, 'märz': 3, maerz: 3, mars: 3, apr: 4, april: 4, avril: 4, may: 5, mai: 5,
  jun: 6, june: 6, juni: 6, juin: 6, jul: 7, july: 7, juli: 7, juillet: 7, aug: 8, august: 8, 'août': 8, aout: 8,
  sep: 9, sept: 9, september: 9, septembre: 9, oct: 10, october: 10, okt: 10, oktober: 10, octobre: 10,
  nov: 11, november: 11, novembre: 11, dec: 12, december: 12, dez: 12, dezember: 12, 'décembre': 12, decembre: 12,
};
const pad = n => String(n).padStart(2, '0');

function parseDate(s) {
  s = String(s || '').trim().replace(/[.,]/g, ' ').replace(/\s+/g, ' ');
  let m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
  if (m) return `${m[1]}-${pad(m[2])}-${pad(m[3])}`;
  m = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})/); // assume MM/DD/YYYY (Google en-US)
  if (m) return `${m[3]}-${pad(m[1])}-${pad(m[2])}`;
  m = s.match(/^([A-Za-zäéû]+) (\d{1,2}) (\d{4})/); // November 1 2026
  if (m && MONTHS[m[1].toLowerCase()]) return `${m[3]}-${pad(MONTHS[m[1].toLowerCase()])}-${pad(m[2])}`;
  m = s.match(/^(\d{1,2}) ([A-Za-zäéû]+) (\d{4})/); // 1 November 2026
  if (m && MONTHS[m[2].toLowerCase()]) return `${m[3]}-${pad(MONTHS[m[2].toLowerCase()])}-${pad(m[1])}`;
  return null;
}

function parseRange(line) {
  const s = String(line || '').replace(/^"|"$/g, '').trim();
  if (/all time|gesamte|toute la/i.test(s)) return { allTime: true, from: null, to: null, raw: s };
  const parts = s.split(/\s+[-–—]\s+/);
  if (parts.length === 2) {
    const from = parseDate(parts[0]), to = parseDate(parts[1]);
    if (from && to) return { from, to, raw: s };
  }
  return { from: null, to: null, raw: s };
}

// Accepts "1,234.56", "1.234,56", "€12.30", "--", "3.5%"
function toNum(v) {
  if (v == null) return 0;
  let s = String(v).trim();
  if (!s || s === '--' || s === '—' || s === ' --') return 0;
  s = s.replace(/[^\d,.\-]/g, '');
  if (/^-?\d{1,3}(\.\d{3})+(,\d+)?$/.test(s) || /^-?\d+,\d{1,2}$/.test(s)) s = s.replace(/\./g, '').replace(',', '.');
  else s = s.replace(/,/g, '');
  const n = parseFloat(s);
  return isNaN(n) ? 0 : n;
}

function decode(buf) {
  if (buf[0] === 0xff && buf[1] === 0xfe) return buf.slice(2).toString('utf16le');
  if (buf[0] === 0xfe && buf[1] === 0xff) { const b = Buffer.from(buf.slice(2)); b.swap16(); return b.toString('utf16le'); }
  if (buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf) return buf.slice(3).toString('utf8');
  return buf.toString('utf8');
}

const COLS = {
  item_id: ['item id', 'product id', 'offer id'],
  title: ['title', 'product title', 'product'],
  impressions: ['impr.', 'impressions', 'impr'],
  clicks: ['clicks', 'product clicks'],
  cost: ['cost', 'kosten', 'coût'],
  conversions: ['conversions', 'conv.', 'conversions (all)'],
  conv_value: ['conv. value', 'conversion value', 'total conv. value', 'conv value'],
  currency: ['currency code', 'currency'],
  market: ['country/territory', 'country of sale', 'market', 'country'],
  day: ['day', 'date', 'tag'],
  campaign: ['campaign', 'kampagne'],
};

function findCol(header, key) {
  const h = header.map(x => String(x || '').trim().toLowerCase());
  for (const name of COLS[key]) { const i = h.indexOf(name); if (i >= 0) return i; }
  return -1;
}

// Item IDs look like shopify_de_9409090879733_47278541078773 (case-insensitive).
function parseItemId(itemId) {
  const m = String(itemId || '').trim().toLowerCase().match(/^shopify_([a-z]{2})_(\d+)_(\d+)$/);
  if (m) return { kind: 'shopify', country: m[1], product_id: m[2], variant_id: m[3], key: `p:${m[2]}` };
  return { kind: 'sku', key: `s:${String(itemId || '').trim().toLowerCase()}` };
}

function parseAdsCsv(buffer) {
  const text = decode(buffer);
  const firstLine = text.split(/\r?\n/).find(l => l.trim()) || '';
  const delimiter = (text.split(/\r?\n/).slice(0, 5).join('\n').match(/\t/g) || []).length > 2 ? '\t' : ',';
  const rows = parse(text, { delimiter, relax_column_count: true, relax_quotes: true, skip_empty_lines: true, bom: true });
  // Header = first row containing a known key column.
  let hi = rows.findIndex(r => r.some(c => /^(item id|day|date|offer id)$/i.test(String(c).trim())));
  if (hi < 0) throw new Error('Could not find a header row with "Item ID" or "Day". Export the Google Ads Products report or a report segmented by Day.');
  const header = rows[hi];
  const pre = rows.slice(0, hi).map(r => r.join(' ').trim()).filter(Boolean);
  let range = { from: null, to: null, raw: '' };
  for (const line of pre) { const r = parseRange(line); if (r.from || r.allTime) { range = r; break; } }
  if (!range.from && !range.allTime && pre[1]) range = parseRange(pre[1]);

  const idx = Object.fromEntries(Object.keys(COLS).map(k => [k, findCol(header, k)]));
  const kind = idx.item_id >= 0 ? 'products' : 'daily';
  if (idx.cost < 0) throw new Error('No "Cost" column found.');
  const body = rows.slice(hi + 1).filter(r => {
    const first = String(r[0] || '').trim().toLowerCase();
    return first && !first.startsWith('total') && !first.startsWith('gesamt');
  });
  let currency = null;
  const out = [];
  for (const r of body) {
    const g = k => (idx[k] >= 0 ? r[idx[k]] : undefined);
    if (!currency && g('currency')) currency = String(g('currency')).trim().toUpperCase();
    const base = {
      impressions: toNum(g('impressions')), clicks: toNum(g('clicks')), cost: toNum(g('cost')),
      conversions: toNum(g('conversions')), conv_value: toNum(g('conv_value')),
    };
    if (kind === 'products') {
      const item = String(g('item_id') || '').trim();
      if (!item || item === '--') continue;
      out.push({ item_id: item.toLowerCase(), title: g('title') || '', market: g('market') || '', ...base, ...parseItemId(item) });
    } else {
      const day = parseDate(g('day'));
      if (!day) continue;
      out.push({ day, campaign: g('campaign') || '', ...base });
    }
  }
  if (kind === 'daily' && out.length && !range.from) {
    const days = out.map(r => r.day).sort();
    range = { from: days[0], to: days[days.length - 1], raw: 'from rows' };
  }
  return { kind, range, currency, rows: out, title: firstLine.replace(/"/g, '').trim() };
}

module.exports = { parseAdsCsv, parseItemId, parseRange, toNum, parseDate };
