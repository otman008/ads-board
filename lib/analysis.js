// Account analysis across report types for one store (or all) and a date range.
// Methods: project stop rules + analyzer skills (P(0) evidence, n-grams, impression share,
// volume gate ~15 conv/month, break-even ROAS, segment deviation).
const { db, getRules } = require('./db');
const { convert } = require('./fx');
const { analyze: analyzeProducts } = require('./rules');
const { campaignRows } = require('./adsdata');
const { dailyStore } = require('./revenue');

const r2 = v => (v == null || !isFinite(v) ? null : Math.round(v * 100) / 100);
const div = (a, b) => (b ? a / b : null);
const daysBetween = (a, b) => Math.round((new Date(b) - new Date(a)) / 86400_000) + 1;

function overlapUploads(kindLike, storeIds, from, to) {
  // latest upload per store whose period overlaps the range
  const rows = db.prepare(`SELECT * FROM ads_uploads WHERE kind LIKE ? AND store_id IN (${storeIds.map(() => '?').join(',')})
    AND (date_from IS NULL OR date_from <= ?) AND (date_to IS NULL OR date_to >= ?) ORDER BY id DESC`).all(kindLike, ...storeIds, to, from);
  // Best match first: most days overlapping the range, then the least extra days outside it, then newest.
  const ov = u => { if (!u.date_from) return 0; const a = u.date_from > from ? u.date_from : from, b = u.date_to < to ? u.date_to : to; return daysBetween(a, b); };
  const extra = u => (u.date_from ? daysBetween(u.date_from, u.date_to) : 9999) - ov(u);
  rows.sort((x, y) => ov(y) - ov(x) || extra(x) - extra(y) || y.id - x.id);
  const seen = new Set(), out = [];
  for (const u of rows) { const k = `${u.store_id}|${u.kind}`; if (!seen.has(k)) { seen.add(k); out.push(u); } }
  return out;
}

function analyzeAccount({ storeId, from, to, currency = 'EUR' }) {
  const R = getRules();
  const stores = storeId ? db.prepare('SELECT * FROM stores WHERE id=?').all(storeId) : db.prepare('SELECT * FROM stores').all();
  if (!stores.length) throw new Error('No stores');
  const ids = stores.map(s => s.id);
  const storeById = new Map(stores.map(s => [s.id, s]));
  const cv = (amt, cur, day) => convert(amt, cur || 'USD', currency, day) ?? amt;
  const notes = [];
  const actions = [];
  const act = (bucket, area, item, why, impact = 0, extra = {}) => actions.push({ bucket, area, item, why, impact: r2(impact), ...extra });
  const periodDays = daysBetween(from, to);
  const monthly = v => (v * 30) / periodDays;

  // ---------- Shopify ----------
  let revenue = 0, refunds = 0, orders = 0, shipping = 0, grossProfit = 0, marginKnown = true;
  const coveredFrom = new Map();
  for (const s of stores) {
    const rv = dailyStore(s, from, to);
    coveredFrom.set(s.id, rv.covered);
    for (const [day, g] of rv.days) {
      const ts = cv(g.total_before, s.currency, day); revenue += ts; orders += g.orders; shipping += cv(g.shipping, s.currency, day); refunds += cv(g.refunds, s.currency, day);
      if (s.margin_pct) grossProfit += ts * s.margin_pct / 100; else marginKnown = false;
    }
    if (rv.missing) notes.push(`${s.name}: no Shopify order data for ${rv.missing[0]} → ${rv.missing[1]}${s.has_all_orders ? '' : ' (connection reads only the last 60 days)'}. Blended ROAS and profit leave out ad spend on those days. Upload Shopify "Total sales over time" (by Day or Month) to fill the gap.`);
  }

  // ---------- Campaigns (time-segmented campaign reports) ----------
  const camp = new Map();
  let spend = 0, gConv = 0, gValue = 0, spendCovered = 0;
  const monthAgg = new Map();
  for (const a of campaignRows(ids, from, to)) {
    const cost = cv(a.cost, a.cur, a.day), val = cv(a.conv_value, a.cur, a.day);
    spend += cost; gConv += a.conversions; gValue += val;
    if ((coveredFrom.get(a.store_id) || (() => false))(a.day)) spendCovered += cost;
    const key = `${a.store_id}|${a.campaign || '(all campaigns)'}`;
    const c = camp.get(key) || { store: storeById.get(a.store_id)?.name, campaign: a.campaign || '(all campaigns)', type: a.campaign_type, cost: 0, clicks: 0, impressions: 0, conv: 0, value: 0, isW: 0, lbW: 0, lrW: 0, isN: 0, budget: 0, months: new Set() };
    c.cost += cost; c.clicks += a.clicks; c.impressions += a.impressions; c.conv += a.conversions; c.value += val; c.months.add(a.day.slice(0, 7));
    if (a.search_is != null) { c.isW += a.search_is * a.impressions; c.lbW += (a.lost_is_budget || 0) * a.impressions; c.lrW += (a.lost_is_rank || 0) * a.impressions; c.isN += a.impressions; }
    if (a.budget) c.budget = a.budget;
    camp.set(key, c);
    const m = a.day.slice(0, 7);
    const mm = monthAgg.get(m) || { month: m, cost: 0, conv: 0, value: 0 };
    mm.cost += cost; mm.conv += a.conversions; mm.value += val; monthAgg.set(m, mm);
  }
  const breakEven = (() => { const ms = stores.filter(s => s.margin_pct); return ms.length === stores.length && ms.length ? 100 / (ms.reduce((t, s) => t + s.margin_pct, 0) / ms.length) : null; })();
  const target = Math.max(R.min_roas, breakEven || 0);
  const totClicks = [...camp.values()].reduce((t, c) => t + c.clicks, 0);
  const p = totClicks ? Math.min(0.5, Math.max(0.001, gConv / totClicks)) : 0.02;
  const minClicks = Math.ceil(Math.log(0.05) / Math.log(1 - p));

  const campaigns = [...camp.values()].map(c => {
    const roas = div(c.value, c.cost), months = Math.max(1, periodDays / 30);
    const is = c.isN ? c.isW / c.isN : null, lostB = c.isN ? c.lbW / c.isN : null, lostR = c.isN ? c.lrW / c.isN : null;
    const convPerMonth = c.conv / months;
    let verdict = 'MAINTAIN', why = '';
    if (c.conv === 0 && c.clicks >= minClicks && c.cost > 0) { verdict = 'STOP'; why = `0 conversions after ${c.clicks} clicks (≥${minClicks} needed for 95% confidence at ${(p * 100).toFixed(1)}% conv. rate)`; }
    else if (roas != null && roas < R.min_roas && c.cost > 0) { verdict = 'REDUCE'; why = `Google ROAS ${roas.toFixed(2)} < ${R.min_roas}`; }
    else if (roas != null && roas >= target * 1.2 && lostB != null && lostB > R.is_budget_lost) { verdict = 'SCALE'; why = `ROAS ${roas.toFixed(2)} and losing ${lostB.toFixed(0)}% impression share to budget`; }
    else if (roas != null && roas >= target * 1.5 && lostR != null && lostR > 30) { verdict = 'TEST'; why = `ROAS ${roas.toFixed(2)} but ${lostR.toFixed(0)}% IS lost to rank: test higher bids / lower tROAS`; }
    else if (roas != null && breakEven && roas < breakEven) { verdict = 'REDUCE'; why = `ROAS ${roas.toFixed(2)} above the stop line but below break-even ${breakEven.toFixed(2)}`; }
    const lowVolume = convPerMonth < R.min_monthly_conv;
    return { ...c, months: undefined, roas: r2(roas), cpa: r2(div(c.cost, c.conv)), ctr: r2(div(c.clicks, c.impressions) * 100), cpc: r2(div(c.cost, c.clicks)),
      search_is: r2(is), lost_is_budget: r2(lostB), lost_is_rank: r2(lostR), conv_per_month: r2(convPerMonth), low_volume: lowVolume, verdict, why,
      cost: r2(c.cost), value: r2(c.value), conv: r2(c.conv) };
  }).sort((a, b) => b.cost - a.cost);
  for (const c of campaigns) {
    if (c.verdict === 'STOP') act('STOP', 'Campaign', `${c.campaign} (${c.store})`, c.why, monthly(c.cost));
    if (c.verdict === 'REDUCE') act('REDUCE', 'Campaign', `${c.campaign} (${c.store})`, c.why, monthly(c.cost - (c.value / target)));
    if (c.verdict === 'SCALE') act('SCALE', 'Campaign', `${c.campaign} (${c.store})`, `${c.why}. Raise budget gradually (≤20%/week).`, monthly(c.value * (c.lost_is_budget / 100)));
    if (c.verdict === 'TEST') act('TEST', 'Campaign', `${c.campaign} (${c.store})`, c.why, 0);
    if (c.low_volume && c.cost > 0) notes.push(`${c.campaign}: ${c.conv_per_month} conv/month is below ~${R.min_monthly_conv}: Smart Bidding (tROAS) results are noisy; judge on longer windows or consolidate.`);
  }
  const months = [...monthAgg.values()].sort((a, b) => a.month.localeCompare(b.month)).map(m => ({ ...m, cost: r2(m.cost), value: r2(m.value), conv: r2(m.conv), roas: r2(div(m.value, m.cost)) }));
  if (!campaigns.length) notes.push('No campaign report in this range: upload a Campaign report segmented by Day (or Month) for spend, ROAS and impression share.');

  // ---------- Search terms ----------
  const stUploads = overlapUploads('search_terms', ids, from, to);
  const terms = [];
  for (const u of stUploads) for (const t of db.prepare('SELECT * FROM ads_search_terms WHERE upload_id=?').all(u.id)) terms.push({ ...t, cost: cv(t.cost, u.currency, u.date_to), conv_value: cv(t.conv_value, u.currency, u.date_to), store: storeById.get(u.store_id)?.name });
  const stP = (() => { const c = terms.reduce((t, x) => t + x.clicks, 0), v = terms.reduce((t, x) => t + x.conversions, 0); return c ? Math.min(0.5, Math.max(0.001, v / c)) : p; })();
  const stMin = Math.ceil(Math.log(0.05) / Math.log(1 - stP));
  const negatives = [], winners = [];
  for (const t of terms) {
    if (/excluded/i.test(t.added)) continue;
    const roas = div(t.conv_value, t.cost);
    if (t.conversions === 0 && (t.clicks >= stMin || t.cost > R.st_cost)) {
      const p0 = Math.pow(1 - stP, t.clicks);
      negatives.push({ term: t.term, campaign: t.campaign, store: t.store, clicks: t.clicks, cost: r2(t.cost), evidence: p0 < 0.05 ? 'strong' : p0 < 0.3 ? 'moderate' : 'weak', match: p0 < 0.05 ? 'exact or phrase negative' : 'exact negative (review)' });
    } else if (t.conversions >= 2 && roas >= target * 1.5 && !/^exact/i.test(t.match_type) && !/added/i.test(t.added)) {
      winners.push({ term: t.term, campaign: t.campaign, store: t.store, conv: t.conversions, cost: r2(t.cost), roas: r2(roas) });
    }
  }
  negatives.sort((a, b) => b.cost - a.cost); winners.sort((a, b) => b.roas - a.roas);
  // n-grams (1 and 2 words) across all terms
  const grams = new Map();
  for (const t of terms) {
    const w = t.term.toLowerCase().split(/\s+/).filter(Boolean);
    const set = new Set();
    for (let i = 0; i < w.length; i++) { set.add(w[i]); if (i < w.length - 1) set.add(`${w[i]} ${w[i + 1]}`); }
    for (const gq of set) { const g = grams.get(gq) || { gram: gq, terms: 0, clicks: 0, cost: 0, conv: 0, value: 0 }; g.terms++; g.clicks += t.clicks; g.cost += t.cost; g.conv += t.conversions; g.value += t.conv_value; grams.set(gq, g); }
  }
  const ngramNegs = [...grams.values()].filter(g => g.conv === 0 && g.terms >= R.ngram_min_terms && (g.cost > R.st_cost || g.clicks >= stMin) && g.gram.length > 2)
    .sort((a, b) => b.cost - a.cost).slice(0, 40).map(g => ({ ...g, cost: r2(g.cost), value: r2(g.value) }));
  const negCost = negatives.reduce((t, x) => t + x.cost, 0);
  if (negatives.length) act('STOP', 'Search terms', `${negatives.length} search terms`, `0 conversions with ≥${stMin} clicks or > ${R.st_cost} spent. Add as negatives (strong evidence: ${negatives.filter(n => n.evidence === 'strong').length}).`, monthly(negCost));
  if (ngramNegs.length) act('STOP', 'Search terms', `${ngramNegs.length} n-gram negatives`, `Words/phrases with 0 conversions across ≥${R.ngram_min_terms} search terms, e.g. "${ngramNegs.slice(0, 3).map(g => g.gram).join('", "')}". Test what each blocks before adding.`, 0);
  if (winners.length) act('SCALE', 'Search terms', `${winners.length} converting search terms`, `ROAS ≥ ${(target * 1.5).toFixed(1)} with 2+ conversions, not yet exact keywords: add as exact match.`, 0);
  if (!stUploads.length) notes.push('No search terms report in this range: upload one to get negative keyword candidates.');

  // ---------- Keywords ----------
  const kwUploads = overlapUploads('keywords', ids, from, to);
  const kws = [];
  for (const u of kwUploads) for (const k of db.prepare('SELECT * FROM ads_keywords WHERE upload_id=?').all(u.id)) kws.push({ ...k, cost: cv(k.cost, u.currency, u.date_to), conv_value: cv(k.conv_value, u.currency, u.date_to), store: storeById.get(u.store_id)?.name });
  const kwSpend = kws.reduce((t, k) => t + k.cost, 0);
  const wastedKw = kws.filter(k => k.conversions === 0 && (k.clicks >= minClicks || k.cost > R.st_cost)).sort((a, b) => b.cost - a.cost)
    .map(k => ({ keyword: k.keyword, match_type: k.match_type, campaign: k.campaign, store: k.store, clicks: k.clicks, cost: r2(k.cost), qs: k.qs }));
  const lowQs = kws.filter(k => k.qs && k.qs <= R.low_qs && k.cost > 0).sort((a, b) => b.cost - a.cost)
    .map(k => ({ keyword: k.keyword, campaign: k.campaign, qs: k.qs, cost: r2(k.cost), weak: [k.exp_ctr, k.ad_rel, k.lp_exp].map((v, i) => /below/i.test(v) ? ['expected CTR', 'ad relevance', 'landing page'][i] : null).filter(Boolean) }));
  const kwLowRoas = kws.filter(k => k.conversions > 0 && div(k.conv_value, k.cost) < R.min_roas && k.cost > R.st_cost).sort((a, b) => b.cost - a.cost)
    .map(k => ({ keyword: k.keyword, campaign: k.campaign, cost: r2(k.cost), roas: r2(div(k.conv_value, k.cost)), conv: k.conversions }));
  if (wastedKw.length) act('STOP', 'Keywords', `${wastedKw.length} keywords`, `0 conversions with enough clicks/spend: pause (record undo).`, monthly(wastedKw.reduce((t, k) => t + k.cost, 0)));
  if (kwLowRoas.length) act('REDUCE', 'Keywords', `${kwLowRoas.length} keywords`, `Converting but ROAS < ${R.min_roas}: lower bids.`, monthly(kwLowRoas.reduce((t, k) => t + k.cost, 0) * 0.3));
  if (lowQs.length) { const sh = lowQs.reduce((t, k) => t + k.cost, 0) / (kwSpend || 1) * 100; act('TEST', 'Keywords', `${lowQs.length} keywords with QS ≤ ${R.low_qs}`, `${sh.toFixed(0)}% of keyword spend. Diagnostic only: fix the weak component (ad relevance → tighter ad groups/RSA copy; landing page → match the page to the query).`, 0); }

  // ---------- Segments ----------
  const segUploads = overlapUploads('segments:%', ids, from, to);
  const segments = {};
  for (const u of segUploads) {
    const dim = u.kind.split(':')[1];
    const rows = db.prepare('SELECT value AS label, SUM(impressions) impressions, SUM(clicks) clicks, SUM(cost) cost, SUM(conversions) conv, SUM(conv_value) val FROM ads_segments WHERE upload_id=? GROUP BY value').all(u.id)
      .map(r => ({ ...r, cost: cv(r.cost, u.currency, u.date_to), val: cv(r.val, u.currency, u.date_to) }));
    const tot = rows.reduce((t, r) => ({ cost: t.cost + r.cost, value: t.value + r.val }), { cost: 0, value: 0 });
    const avg = div(tot.value, tot.cost);
    const list = rows.map(r => {
      const roas = div(r.val, r.cost), share = div(r.cost, tot.cost) * 100;
      let adj = null;
      if (share >= R.seg_min_share && avg) {
        if (r.conv === 0 && r.clicks >= minClicks) adj = 'Exclude / −100%';
        else if (roas < avg * 0.35) adj = `Exclude or bid down 50% (ROAS far below average)`;
        else if (roas < avg * 0.7) adj = `Bid down ≈${Math.min(50, Math.round((1 - roas / avg) * 100))}%`;
        else if (roas > avg * 1.3) adj = `Bid up ≈${Math.min(50, Math.round((roas / avg - 1) * 100))}%`;
      }
      return { value: r.label, cost: r2(r.cost), clicks: r.clicks, conv: r2(r.conv), conv_value: r2(r.val), roas: r2(roas), share: r2(share), adj };
    }).sort((a, b) => b.cost - a.cost);
    (segments[dim] = segments[dim] || []).push({ store: storeById.get(u.store_id)?.name, period: `${u.date_from} → ${u.date_to}`, avg_roas: r2(avg), rows: list });
    for (const x of list.filter(x => x.adj)) {
      const bucket = x.adj.startsWith('Exclude /') ? 'STOP' : (x.adj.startsWith('Bid down') || x.adj.startsWith('Exclude or')) ? 'REDUCE' : 'SCALE';
      act(bucket, `Segment: ${dim.replace('_', ' ')}`, `${x.value} (${storeById.get(u.store_id)?.name})`, `ROAS ${x.roas ?? 0} vs account ${r2(avg)} on ${x.share}% of spend → ${x.adj}. For tROAS campaigns use exclusions/structure rather than bid adjustments.`, bucket === 'STOP' ? monthly(x.cost) : 0);
    }
  }

  // ---------- Products (latest product report per store) ----------
  const prodUploads = overlapUploads('products', ids, from, to);
  const products = [];
  for (const u of prodUploads) {
    try {
      const a = analyzeProducts(u.id);
      products.push({ store: a.store.name, upload_id: u.id, period: a.period, summary: a.summary, checks: a.checks.filter(c => c.level !== 'ok'),
        top_stops: a.products.filter(p => p.status.startsWith('STOP')).slice(0, 15).map(p => ({ title: p.title, cost: p.cost, clicks: p.clicks, orders: p.orders, roas: p.roas, reasons: p.reasons, flags: p.flags })),
        top_ok: a.products.filter(p => p.status === 'OK').sort((x, y) => y.revenue - x.revenue).slice(0, 10).map(p => ({ title: p.title, cost: p.cost, revenue: p.revenue, orders: p.orders, roas: p.roas, tier: p.tier, flags: p.flags })) });
      if (a.summary.stop_count) act('STOP', 'Products', `${a.summary.stop_count} products (${a.store.name})`, `Per stop rules (${a.period.from} → ${a.period.to}): exclude ${a.summary.exclude_item_ids} item IDs.`, (a.summary.stop_spend * 30) / (a.period.days || 30));
    } catch (e) { notes.push(`Product report #${u.id}: ${e.message}`); }
  }
  if (!prodUploads.length) notes.push('No product report in this range: upload one to run the product stop rules.');

  const bucketOrder = { STOP: 0, REDUCE: 1, SCALE: 2, TEST: 3, MAINTAIN: 4 };
  actions.sort((a, b) => bucketOrder[a.bucket] - bucketOrder[b.bucket] || (b.impact || 0) - (a.impact || 0));
  const savings = actions.filter(a => a.bucket === 'STOP' || a.bucket === 'REDUCE').reduce((t, a) => t + (a.impact || 0), 0);

  return {
    params: { store: storeId ? stores[0].name : 'All stores', from, to, days: periodDays, currency },
    summary: {
      spend: r2(spend), google_conversions: r2(gConv), google_value: r2(gValue), google_roas: r2(div(gValue, spend)), cpa: r2(div(spend, gConv)),
      shopify_revenue: r2(revenue), shopify_orders: orders, refunds: r2(refunds), shipping: r2(shipping),
      blended_roas: r2(div(revenue, spendCovered)), spend_with_shopify_data: r2(spendCovered), break_even_roas: r2(breakEven),
      gross_profit: marginKnown ? r2(grossProfit) : null, profit_after_ads: marginKnown ? r2(grossProfit - spendCovered) : null,
      est_monthly_savings: r2(savings), conv_rate: r2(p * 100), min_clicks_95: minClicks,
    },
    months, campaigns, search_terms: { uploads: stUploads.length, total: terms.length, negatives: negatives.slice(0, 200), ngrams: ngramNegs, winners: winners.slice(0, 50), min_clicks: stMin },
    keywords: { uploads: kwUploads.length, total: kws.length, wasted: wastedKw.slice(0, 100), low_qs: lowQs.slice(0, 50), low_roas: kwLowRoas.slice(0, 50) },
    segments, products, actions, notes,
  };
}

module.exports = { analyzeAccount };
