// <Store>_stop_rules.xlsx as described in the rules doc.
const ExcelJS = require('exceljs');

async function buildWorkbook(a) {
  const wb = new ExcelJS.Workbook();
  wb.creator = 'Ads Board';
  const cur = a.ads_currency;
  const head = (ws, cols) => {
    ws.columns = cols;
    ws.getRow(1).font = { bold: true, color: { argb: 'FFFFFFFF' } };
    ws.getRow(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1F2937' } };
    ws.views = [{ state: 'frozen', ySplit: 1 }];
    ws.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: cols.length } };
  };
  const money = `#,##0.00 "${cur}"`;
  const stops = a.products.filter(p => p.status.startsWith('STOP'));

  const s1 = wb.addWorksheet('STOP list');
  head(s1, [
    { header: 'Status', key: 'status', width: 16 }, { header: 'Product', key: 'title', width: 48 },
    { header: 'Product ID', key: 'product_id', width: 16 }, { header: `Spend`, key: 'cost', width: 12, style: { numFmt: money } },
    { header: 'Clicks', key: 'clicks', width: 8 }, { header: 'Impr.', key: 'impressions', width: 10 },
    { header: 'CTR %', key: 'ctr', width: 8 }, { header: 'CPC', key: 'cpc', width: 8, style: { numFmt: money } },
    { header: 'Orders', key: 'orders', width: 8 }, { header: 'Shopify revenue', key: 'revenue', width: 14, style: { numFmt: money } },
    { header: 'ROAS', key: 'roas', width: 8 }, { header: 'Google conv.', key: 'conversions', width: 10 },
    { header: 'Reasons', key: 'reasons', width: 60 }, { header: 'Flags', key: 'flags', width: 60 },
    { header: 'Evidence P(0)', key: 'evidence', width: 14 }, { header: 'Item IDs', key: 'items', width: 50 },
  ]);
  for (const p of stops) s1.addRow({ ...p, reasons: p.reasons.join('; '), flags: p.flags.join('; '), evidence: p.evidence ? `${p.evidence} (${p.p0})` : '', items: p.item_ids.join(', ') });

  const s2 = wb.addWorksheet('Item IDs to exclude');
  head(s2, [{ header: 'Item ID', key: 'id', width: 50 }]);
  const seen = new Set();
  for (const p of stops) for (const id of p.item_ids) if (!seen.has(id)) { seen.add(id); s2.addRow({ id }); }

  const s3 = wb.addWorksheet('Rules');
  head(s3, [{ header: 'Setting', key: 'k', width: 44 }, { header: 'Value', key: 'v', width: 30 }]);
  const R = a.rules;
  [
    ['Store', a.store.name], ['Ads period', `${a.period.from} → ${a.period.to} (${a.period.days} days)`],
    ['Ads currency', cur], ['Shopify currency', a.store.currency],
    ['Revenue definition', 'Total sales + refunds (refunds added back, discounts deducted)'],
    ['0 sales: clicks greater than', R.zero_clicks], ['0 sales: impressions greater than', R.zero_impr],
    ['0 sales: CTR below %', R.zero_ctr], ['0 sales: spend greater than', R.zero_spend],
    ['0 sales: CPC above', R.zero_cpc], ['0 sales: CPC rule min clicks (greater than)', R.zero_cpc_clicks],
    ['Has sales: STOP if ROAS below', R.min_roas], ['Bid-cut zone: ROAS from', R.close_roas], ['Bid-cut zone: min orders', R.close_orders],
    ['Gross margin % (break-even ROAS)', a.store.margin_pct || 'not set'],
  ].forEach(([k, v]) => s3.addRow({ k, v }));
  s3.addRow({});
  s3.addRow({ k: 'Checks', v: '' }).font = { bold: true };
  for (const c of a.checks) s3.addRow({ k: `[${c.level}] ${c.title}`, v: c.detail });
  s3.addRow({});
  s3.addRow({ k: 'Insights', v: '' }).font = { bold: true };
  for (const i of a.insights) s3.addRow({ k: i });

  const s4 = wb.addWorksheet('All products');
  head(s4, [
    { header: 'Status', key: 'status', width: 16 }, { header: 'Tier', key: 'tier', width: 10 },
    { header: 'Product', key: 'title', width: 48 }, { header: 'Product ID', key: 'product_id', width: 16 },
    { header: 'Markets', key: 'markets', width: 14 }, { header: 'Spend', key: 'cost', width: 12, style: { numFmt: money } },
    { header: 'Impr.', key: 'impressions', width: 10 }, { header: 'Clicks', key: 'clicks', width: 8 },
    { header: 'CTR %', key: 'ctr', width: 8 }, { header: 'CPC', key: 'cpc', width: 8, style: { numFmt: money } },
    { header: 'Google conv.', key: 'conversions', width: 10 }, { header: 'Google value', key: 'conv_value', width: 12, style: { numFmt: money } },
    { header: 'Google ROAS', key: 'google_roas', width: 10 }, { header: 'Orders', key: 'orders', width: 8 },
    { header: 'Units', key: 'units', width: 8 }, { header: 'Shopify revenue', key: 'revenue', width: 14, style: { numFmt: money } },
    { header: `Revenue (${a.store.currency})`, key: 'revenue_shop', width: 14 }, { header: `Refunds (${a.store.currency})`, key: 'refunds_shop', width: 12 },
    { header: 'ROAS', key: 'roas', width: 8 }, { header: 'Reasons', key: 'reasons', width: 50 }, { header: 'Flags', key: 'flags', width: 50 },
    { header: 'Item IDs', key: 'items', width: 50 },
  ]);
  for (const p of a.products) s4.addRow({ ...p, markets: p.markets.join(', '), reasons: p.reasons.join('; '), flags: p.flags.join('; '), items: p.item_ids.join(', ') });

  return wb.xlsx.writeBuffer();
}

module.exports = { buildWorkbook };
