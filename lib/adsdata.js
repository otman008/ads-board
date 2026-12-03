// Campaign spend rows without double counting: when the same store/account has day, week and month
// uploads for a month, only the finest grain is used for that month.
const { db } = require('./db');
const RANK = { day: 0, week: 1, month: 2 };

function campaignRows(storeIds, from, to) {
  if (!storeIds.length) return [];
  const rows = db.prepare(`SELECT d.*, COALESCE(d.grain,'day') g, u.currency cur, u.account_label label FROM ads_daily d JOIN ads_uploads u ON u.id=d.upload_id
    WHERE d.store_id IN (${storeIds.map(() => '?').join(',')}) AND d.day BETWEEN ? AND ?`).all(...storeIds, from, to);
  const best = new Map();
  for (const r of rows) {
    const k = `${r.store_id}|${r.label}|${r.day.slice(0, 7)}`;
    const rk = RANK[r.g] ?? 0;
    if (!best.has(k) || rk < best.get(k)) best.set(k, rk);
  }
  return rows.filter(r => (RANK[r.g] ?? 0) === best.get(`${r.store_id}|${r.label}|${r.day.slice(0, 7)}`));
}

module.exports = { campaignRows };
