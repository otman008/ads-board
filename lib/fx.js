// Daily ECB exchange rates (via Frankfurter, free, no key). Stored EUR-based: 1 EUR = rate CUR.
const { db } = require('./db');

const FX_URL = process.env.FX_URL || 'https://api.frankfurter.dev/v1';
let cache = null; // Map currency -> sorted [[day, rate]]

function loadCache() {
  cache = new Map();
  for (const r of db.prepare('SELECT day, currency, rate FROM fx_rates ORDER BY day').all()) {
    if (!cache.has(r.currency)) cache.set(r.currency, []);
    cache.get(r.currency).push([r.day, r.rate]);
  }
}

async function refreshRates(fromDay) {
  const last = db.prepare('SELECT MAX(day) d FROM fx_rates').get().d;
  const start = fromDay && (!last || fromDay < (db.prepare('SELECT MIN(day) d FROM fx_rates').get().d || '9999')) ? fromDay
    : (last || new Date(Date.now() - 400 * 86400_000).toISOString().slice(0, 10));
  const res = await fetch(`${FX_URL}/${start}..?base=EUR`);
  if (!res.ok) throw new Error(`FX HTTP ${res.status}`);
  const j = await res.json();
  const ins = db.prepare('INSERT OR REPLACE INTO fx_rates(day,currency,rate) VALUES(?,?,?)');
  db.transaction(() => {
    for (const [day, rates] of Object.entries(j.rates || {})) for (const [cur, rate] of Object.entries(rates)) ins.run(day, cur, rate);
  })();
  loadCache();
}

// Rate of 1 EUR in `cur` on `day` (latest published rate on or before that day).
function eurRate(cur, day) {
  if (!cur || cur === 'EUR') return 1;
  if (!cache) loadCache();
  const arr = cache.get(cur);
  if (!arr || !arr.length) return null;
  let lo = 0, hi = arr.length - 1, best = arr[0][1];
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (arr[mid][0] <= day) { best = arr[mid][1]; lo = mid + 1; } else hi = mid - 1;
  }
  return best;
}

function convert(amount, from, to, day) {
  if (!amount) return 0;
  if (from === to) return amount;
  const rf = eurRate(from, day), rt = eurRate(to, day);
  if (rf == null || rt == null) return null;
  return amount / rf * rt;
}

function rateInfo(from, to, day) {
  const v = convert(1, from, to, day);
  return v == null ? null : Math.round(v * 10000) / 10000;
}

module.exports = { refreshRates, convert, rateInfo, loadCache };
