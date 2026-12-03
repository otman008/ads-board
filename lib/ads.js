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
  item_id: ['item id', 'offer id'],
  title: ['title', 'product title', 'product'],
  impressions: ['impr.', 'impressions', 'impr'],
  clicks: ['clicks', 'product clicks'],
  cost: ['cost', 'kosten', 'coût'],
  conversions: ['conversions', 'conv.', 'conversions (all)'],
  conv_value: ['conv. value', 'conversion value', 'total conv. value', 'conv value'],
  currency: ['currency code', 'currency'],
  market: ['country/territory', 'country of sale', 'market'],
  day: ['day', 'date', 'tag'],
  week: ['week'],
  month: ['month'],
  campaign: ['campaign', 'kampagne'],
  campaign_type: ['campaign type'],
  budget: ['budget'],
  search_is: ['search impr. share', 'impr. share', 'search impression share'],
  lost_is_budget: ['search lost is (budget)', 'lost is (budget)', 'search lost impr. share (budget)'],
  lost_is_rank: ['search lost is (rank)', 'lost is (rank)', 'search lost impr. share (rank)'],
  term: ['search term', 'suchbegriff'],
  match_type: ['match type', 'search terms match type', 'keyword match type'],
  ad_group: ['ad group', 'anzeigengruppe'],
  keyword: ['keyword', 'search keyword', 'keyword text'],
  added: ['added/excluded'],
  status: ['status', 'keyword status', 'search keyword status'],
  qs: ['quality score', 'qual. score'],
  exp_ctr: ['exp. ctr', 'expected ctr'],
  ad_rel: ['ad relevance', 'ad rel.'],
  lp_exp: ['landing page exp.', 'landing page experience', 'landing page exp'],
  device: ['device', 'gerät'],
  location: ['country/territory (user location)', 'country/territory (matched)', 'location', 'user location', 'region (user location)', 'city (user location)', 'country/territory'],
  dow: ['day of the week', 'day of week'],
  hour: ['hour of the day', 'hour of day', 'hour'],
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

function parseMonth(s) {
  s = String(s || '').trim();
  let m = s.match(/^(\d{4})-(\d{1,2})/);
  if (m) return `${m[1]}-${pad(m[2])}-01`;
  m = s.replace(/[.,]/g, ' ').match(/^([A-Za-zäéû]+)\s+(\d{4})/);
  if (m && MONTHS[m[1].toLowerCase()]) return `${m[2]}-${pad(MONTHS[m[1].toLowerCase()])}-01`;
  return parseDate(s);
}

const HEADER_KEYS = /^(item id|offer id|day|date|week|month|search term|keyword|search keyword|campaign|device|day of the week|day of week|hour of the day|hour of day|country\/territory.*|location)$/i;

// Report kinds:
//  products      Item ID [+ Day/Week/Month]           -> stop rules, spend by product
//  campaigns     Day/Week/Month [+ Campaign, IS cols] -> daily/monthly spend, campaign analysis
//  search_terms  Search term                          -> negatives, n-grams, winners
//  keywords      Keyword (+ Quality Score)            -> wasted keywords, QS
//  segments      Device | Location | Day of week | Hour | Campaign only -> bid adjustments
function parseAdsCsv(buffer) {
  const text = decode(buffer);
  const firstLine = text.split(/\r?\n/).find(l => l.trim()) || '';
  const delimiter = (text.split(/\r?\n/).slice(0, 5).join('\n').match(/\t/g) || []).length > 2 ? '\t' : ',';
  const rows = parse(text, { delimiter, relax_column_count: true, relax_quotes: true, skip_empty_lines: true, bom: true });
  const hi = rows.findIndex(r => r.filter(c => HEADER_KEYS.test(String(c).trim())).length >= 1 && r.some(c => /^(cost|kosten|coût)$/i.test(String(c).trim())));
  if (hi < 0) throw new Error('No header row with a "Cost" column found. See the Report guide tab for which columns to include.');
  const header = rows[hi];
  const pre = rows.slice(0, hi).map(r => r.join(' ').trim()).filter(Boolean);
  let range = { from: null, to: null, raw: '' };
  for (const line of pre) { const r = parseRange(line); if (r.from || r.allTime) { range = r; break; } }
  if (!range.from && !range.allTime && pre[1]) range = parseRange(pre[1]);

  const idx = Object.fromEntries(Object.keys(COLS).map(k => [k, findCol(header, k)]));
  const timeCol = idx.day >= 0 ? 'day' : idx.week >= 0 ? 'week' : idx.month >= 0 ? 'month' : null;
  let kind, dimension = null;
  if (idx.item_id >= 0) kind = 'products';
  else if (idx.term >= 0) kind = 'search_terms';
  else if (idx.keyword >= 0) kind = 'keywords';
  else if (idx.device >= 0) { kind = 'segments'; dimension = 'device'; }
  else if (idx.dow >= 0) { kind = 'segments'; dimension = 'day_of_week'; }
  else if (idx.hour >= 0) { kind = 'segments'; dimension = 'hour'; }
  else if (idx.location >= 0) { kind = 'segments'; dimension = 'location'; }
  else if (timeCol) kind = 'campaigns';
  else if (idx.campaign >= 0) { kind = 'segments'; dimension = 'campaign'; }
  else throw new Error('Unknown report: add Item ID, Search term, Keyword, Day/Week/Month, Device, Location, Day of week or Hour.');

  const body = rows.slice(hi + 1).filter(r => {
    const first = String(r[0] || '').trim().toLowerCase();
    return first && !first.startsWith('total') && !first.startsWith('gesamt');
  });
  let currency = null;
  const out = [];
  const pct = v => { const n = toNum(String(v || '').replace('<', '').replace('>', '')); return v == null || String(v).trim() === '--' ? null : n; };
  for (const r of body) {
    const g = k => (idx[k] >= 0 ? r[idx[k]] : undefined);
    if (!currency && g('currency')) currency = String(g('currency')).trim().toUpperCase();
    const base = {
      impressions: toNum(g('impressions')), clicks: toNum(g('clicks')), cost: toNum(g('cost')),
      conversions: toNum(g('conversions')), conv_value: toNum(g('conv_value')),
    };
    let day = null;
    if (timeCol) { day = timeCol === 'month' ? parseMonth(g('month')) : parseDate(g(timeCol)); if (!day) continue; }
    if (kind === 'products') {
      const item = String(g('item_id') || '').trim();
      if (!item || item === '--') continue;
      out.push({ item_id: item.toLowerCase(), title: g('title') || '', market: g('market') || '', day, ...base, ...parseItemId(item) });
    } else if (kind === 'campaigns') {
      out.push({ day, campaign: g('campaign') || '', campaign_type: g('campaign_type') || '', budget: toNum(g('budget')),
        search_is: pct(g('search_is')), lost_is_budget: pct(g('lost_is_budget')), lost_is_rank: pct(g('lost_is_rank')), ...base });
    } else if (kind === 'search_terms') {
      const term = String(g('term') || '').trim(); if (!term) continue;
      out.push({ term, match_type: g('match_type') || '', campaign: g('campaign') || '', ad_group: g('ad_group') || '', keyword: g('keyword') || '', added: g('added') || '', ...base });
    } else if (kind === 'keywords') {
      const kw = String(g('keyword') || '').trim(); if (!kw) continue;
      out.push({ keyword: kw, match_type: g('match_type') || '', campaign: g('campaign') || '', ad_group: g('ad_group') || '', status: g('status') || '',
        qs: idx.qs >= 0 && String(g('qs')).trim() !== '--' ? toNum(g('qs')) || null : null, exp_ctr: g('exp_ctr') || '', ad_rel: g('ad_rel') || '', lp_exp: g('lp_exp') || '', ...base });
    } else {
      const col = { device: 'device', day_of_week: 'dow', hour: 'hour', location: 'location', campaign: 'campaign' }[dimension];
      const value = String(g(col) || '').trim(); if (!value) continue;
      out.push({ dimension, value, campaign: dimension === 'campaign' ? '' : (g('campaign') || ''), ...base });
    }
  }
  if (timeCol && out.length && !range.from) {
    const days = out.map(r => r.day).sort();
    let to = days[days.length - 1];
    if (timeCol === 'month') { const d = new Date(to + 'T00:00:00Z'); to = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).toISOString().slice(0, 10); }
    if (timeCol === 'week') to = new Date(new Date(to + 'T00:00:00Z').getTime() + 6 * 86400_000).toISOString().slice(0, 10);
    range = { from: days[0], to, raw: 'from rows' };
  }
  return { kind, grain: timeCol, dimension, range, currency, rows: out, title: firstLine.replace(/"/g, '').trim() };
}

module.exports = { parseAdsCsv, parseItemId, parseRange, toNum, parseDate, parseMonth, decode };
