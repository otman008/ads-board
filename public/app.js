// Ads Board front end (vanilla JS + Chart.js)
const $ = s => document.querySelector(s);
const $$ = s => [...document.querySelectorAll(s)];
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const state = { tab: 'overview', currency: 'EUR', from: null, to: null, charts: {}, stores: [] };

async function api(path, opts = {}) {
  const r = await fetch(path, { headers: { 'Content-Type': 'application/json' }, ...opts, body: opts.body && typeof opts.body !== 'string' ? JSON.stringify(opts.body) : opts.body });
  if (r.status === 401) { location.href = '/login'; throw new Error('Not logged in'); }
  const ct = r.headers.get('content-type') || '';
  const data = ct.includes('json') ? await r.json() : await r.text();
  if (!r.ok) throw new Error(data.error || data || r.statusText);
  return data;
}
function toast(msg, ms = 3500) { const t = $('#toast'); t.textContent = msg; t.classList.remove('hidden'); clearTimeout(t._h); t._h = setTimeout(() => t.classList.add('hidden'), ms); }
const fmtMoney = (v, cur = state.currency, d = 0) => v == null ? '–' : new Intl.NumberFormat('en-GB', { style: 'currency', currency: cur, maximumFractionDigits: d, minimumFractionDigits: d }).format(v);
const fmtNum = (v, d = 0) => v == null ? '–' : new Intl.NumberFormat('en-GB', { maximumFractionDigits: d, minimumFractionDigits: d }).format(v);
const iso = d => d.toISOString().slice(0, 10);
const cssVar = n => getComputedStyle(document.documentElement).getPropertyValue(n).trim();

// ---------- date range ----------
function setRange(r) {
  const now = new Date(); const t = new Date(Date.UTC(now.getFullYear(), now.getMonth(), now.getDate()));
  let f = t, to = t;
  if (r === 'yesterday') { f = to = new Date(t - 86400000); }
  else if (r === '7' || r === '30' || r === '90') f = new Date(t - (Number(r) - 1) * 86400000);
  else if (r === 'mtd') f = new Date(Date.UTC(t.getUTCFullYear(), t.getUTCMonth(), 1));
  else if (r === 'lastm') { f = new Date(Date.UTC(t.getUTCFullYear(), t.getUTCMonth() - 1, 1)); to = new Date(Date.UTC(t.getUTCFullYear(), t.getUTCMonth(), 0)); }
  state.from = iso(f); state.to = iso(to);
  $('#from').value = state.from; $('#to').value = state.to;
  $$('#ranges button').forEach(b => b.classList.toggle('on', b.dataset.r === r));
}
$('#ranges').onclick = e => { if (e.target.dataset.r) { setRange(e.target.dataset.r); refresh(); } };
$('#from').onchange = $('#to').onchange = () => { state.from = $('#from').value; state.to = $('#to').value; $$('#ranges button').forEach(b => b.classList.remove('on')); refresh(); };
$('#curseg').onclick = e => { if (!e.target.dataset.c) return; state.currency = e.target.dataset.c; $$('#curseg button').forEach(b => b.classList.toggle('on', b === e.target)); refresh(); };
$('#tabs').onclick = e => { if (e.target.dataset.tab) showTab(e.target.dataset.tab); };
$('#logout').onclick = async () => { await api('/api/logout', { method: 'POST' }); location.href = '/login'; };

function showTab(t) {
  state.tab = t;
  $$('#tabs button').forEach(b => b.classList.toggle('active', b.dataset.tab === t));
  $$('main > section').forEach(s => s.classList.toggle('hidden', s.id !== `tab-${t}`));
  $('#filters').classList.toggle('hidden', ['rules', 'stores', 'settings'].includes(t));
  $('#storeFilter').classList.toggle('hidden', t !== 'products');
  refresh();
}
function refresh() {
  ({ overview: loadOverview, products: loadProducts, ads: loadAds, rules: loadRulesTab, stores: loadStores, settings: loadSettings })[state.tab]?.().catch(e => toast(e.message));
}

// ---------- tables ----------
// cols: [{k, label, n (numeric), fmt(v,row), html(row)}]
function renderTable(el, cols, rows, { sortKey, desc = true, empty = 'No data yet' } = {}) {
  el._state = el._state || { sortKey, desc };
  const st = el._state;
  const sorted = st.sortKey ? [...rows].sort((a, b) => { const x = a[st.sortKey], y = b[st.sortKey]; const c = (x ?? -Infinity) > (y ?? -Infinity) ? 1 : (x ?? -Infinity) < (y ?? -Infinity) ? -1 : 0; return st.desc ? -c : c; }) : rows;
  el.innerHTML = `<thead><tr>${cols.map(c => `<th class="${c.n ? 'n' : ''}" data-k="${c.k}">${esc(c.label)}${st.sortKey === c.k ? (st.desc ? ' ↓' : ' ↑') : ''}</th>`).join('')}</tr></thead>
  <tbody>${sorted.length ? sorted.map(r => `<tr>${cols.map(c => `<td class="${c.n ? 'n' : ''}">${c.html ? c.html(r) : esc(c.fmt ? c.fmt(r[c.k], r) : r[c.k] ?? '')}</td>`).join('')}</tr>`).join('') : `<tr><td colspan="${cols.length}" class="empty">${empty}</td></tr>`}</tbody>`;
  el.querySelectorAll('th').forEach(th => th.onclick = () => { const k = th.dataset.k; st.desc = st.sortKey === k ? !st.desc : true; st.sortKey = k; renderTable(el, cols, rows, {}); });
}

// ---------- charts ----------
function barChart(id, labels, data, colorVar, { money = true, cur } = {}) {
  const ctx = document.getElementById(id);
  state.charts[id]?.destroy();
  const color = cssVar(colorVar);
  state.charts[id] = new Chart(ctx, {
    type: 'bar',
    data: { labels, datasets: [{ data, backgroundColor: color, hoverBackgroundColor: color, borderRadius: { topLeft: 4, topRight: 4 }, borderSkipped: 'bottom', maxBarThickness: 28, categoryPercentage: 0.85, barPercentage: 0.9 }] },
    options: {
      maintainAspectRatio: false, animation: false,
      interaction: { mode: 'index', intersect: false },
      plugins: { legend: { display: false }, tooltip: { callbacks: { label: c => money ? fmtMoney(c.parsed.y, cur || state.currency, 2) : fmtNum(c.parsed.y) } } },
      scales: {
        x: { grid: { display: false }, ticks: { color: cssVar('--text-secondary'), maxRotation: 0, autoSkip: true, maxTicksLimit: 10, callback(v) { const l = this.getLabelForValue(v); return l.slice(5); } }, border: { color: cssVar('--border') } },
        y: { beginAtZero: true, grid: { color: cssVar('--grid') }, border: { display: false }, ticks: { color: cssVar('--text-secondary'), maxTicksLimit: 5, callback: v => money ? fmtMoney(v, cur || state.currency) : fmtNum(v) } },
      },
    },
  });
}

// ---------- overview ----------
async function loadOverview() {
  const d = await api(`/api/overview?from=${state.from}&to=${state.to}&currency=${state.currency}`);
  const t = d.totals, cur = d.currency;
  $('#fxinfo').textContent = d.fx.USD ? `1 EUR = ${d.fx.USD} USD (ECB, ${d.to})` : '';
  const delta = (now, prev) => { if (!prev) return ''; const p = (now / prev - 1) * 100; return `<div class="delta ${p >= 0 ? 'up' : 'down'}">${p >= 0 ? '▲' : '▼'} ${Math.abs(p).toFixed(0)}% vs previous ${d.days.length} days</div>`; };
  const kpi = (label, value, extra = '') => `<div class="card kpi"><div class="label">${label}</div><div class="value">${value}</div>${extra}</div>`;
  $('#kpis').innerHTML = [
    kpi('Total sales', fmtMoney(t.total_sales, cur), delta(t.total_sales, d.prev.total_sales)),
    kpi('Orders', fmtNum(t.orders), delta(t.orders, d.prev.orders)),
    kpi('Avg. order value', fmtMoney(t.aov, cur, 2)),
    kpi('Shipping charged', fmtMoney(t.shipping, cur)),
    kpi('Discounts', fmtMoney(t.discounts, cur)),
    kpi('Refunds', fmtMoney(t.refunds, cur), `<div class="delta">${t.total_sales ? ((t.refunds / t.total_sales) * 100).toFixed(1) : 0}% of sales</div>`),
    kpi('Net after refunds', fmtMoney(t.net, cur)),
    kpi('Ad spend', d.has_ads_daily ? fmtMoney(t.spend, cur) : '–', d.has_ads_daily ? '' : '<div class="delta">upload daily CSV</div>'),
    kpi('Blended ROAS', t.roas ? fmtNum(t.roas, 2) : '–', t.roas ? '<div class="delta">total sales ÷ spend</div>' : ''),
  ].join('');
  if (d.fx_missing.length) toast(`No exchange rate for ${d.fx_missing.join(', ')}: amounts shown unconverted.`);
  $('#salesSub').textContent = `${state.stores.length || d.stores.length} stores, ${cur}`;
  barChart('chSales', d.days, d.daily.map(x => x.total_sales), '--series-1');
  barChart('chSpend', d.days, d.daily.map(x => x.spend), '--series-2');
  $('#spendNote').textContent = d.has_ads_daily ? '' : 'No daily spend uploaded for this period. Upload a Google Ads report segmented by Day in the "Google Ads spend" tab.';
  renderTable($('#tblStores'), [
    { k: 'name', label: 'Store', html: r => `<span class="status-dot ${r.sync_status === 'ok' ? 'ok' : r.sync_status === 'error' ? 'error' : 'syncing'}"></span>${esc(r.name)} <span class="muted small">${esc(r.currency || '')}</span>` },
    { k: 'orders', label: 'Orders', n: 1, fmt: v => fmtNum(v) },
    { k: 'total_sales', label: 'Total sales', n: 1, fmt: v => fmtMoney(v, cur) },
    { k: 'shipping', label: 'Shipping', n: 1, fmt: v => fmtMoney(v, cur) },
    { k: 'discounts', label: 'Discounts', n: 1, fmt: v => fmtMoney(v, cur) },
    { k: 'taxes', label: 'Taxes', n: 1, fmt: v => fmtMoney(v, cur) },
    { k: 'refunds', label: 'Refunds', n: 1, fmt: v => fmtMoney(v, cur) },
    { k: 'net', label: 'Net', n: 1, fmt: v => fmtMoney(v, cur) },
    { k: 'aov', label: 'AOV', n: 1, fmt: v => fmtMoney(v, cur, 2) },
    { k: 'spend', label: 'Ad spend', n: 1, fmt: v => v ? fmtMoney(v, cur) : '–' },
    { k: 'roas', label: 'ROAS', n: 1, fmt: v => v ? fmtNum(v, 2) : '–' },
  ], d.stores, { sortKey: 'total_sales', empty: 'No stores connected yet. Go to the Stores tab.' });
}

// ---------- products ----------
let prodRows = [];
async function loadProducts() {
  const sel = $('#storeFilter');
  if (sel.options.length <= 1) { const ss = await api('/api/stores'); ss.forEach(s => sel.add(new Option(s.name, s.id))); }
  const d = await api(`/api/products?from=${state.from}&to=${state.to}&currency=${state.currency}${sel.value ? `&store=${sel.value}` : ''}`);
  prodRows = d.rows; drawProducts();
}
$('#storeFilter').onchange = () => loadProducts().catch(e => toast(e.message));
$('#prodSearch').oninput = () => drawProducts();
function drawProducts() {
  const q = $('#prodSearch').value.toLowerCase();
  const rows = prodRows.filter(r => !q || (r.title || '').toLowerCase().includes(q) || (r.product_id || '').includes(q));
  $('#prodCount').textContent = `${rows.length} products`;
  const cur = state.currency;
  renderTable($('#tblProducts'), [
    { k: 'title', label: 'Product', html: r => `${esc(r.title)}<div class="muted small mono">${esc(r.product_id || '')}</div>` },
    { k: 'store', label: 'Store' },
    { k: 'orders', label: 'Orders', n: 1, fmt: v => fmtNum(v) },
    { k: 'units', label: 'Units', n: 1, fmt: v => fmtNum(v) },
    { k: 'discounts', label: 'Discounts', n: 1, fmt: v => fmtMoney(v, cur, 2) },
    { k: 'total_sales', label: 'Total sales', n: 1, fmt: v => fmtMoney(v, cur, 2) },
    { k: 'refunds', label: 'Refunded', n: 1, fmt: v => v ? fmtMoney(v, cur, 2) : '–' },
    { k: 'refund_units', label: 'Units refunded', n: 1, fmt: v => v || '–' },
    { k: 'refund_rate', label: 'Refund %', n: 1, fmt: v => v ? `${fmtNum(v, 1)}%` : '–' },
    { k: 'net', label: 'Net', n: 1, fmt: v => fmtMoney(v, cur, 2) },
  ], rows.slice(0, 1000), { sortKey: 'total_sales' });
}

// ---------- ads ----------
async function fillStoreSelect(sel) {
  const ss = await api('/api/stores'); state.stores = ss;
  const v = sel.value; sel.innerHTML = ss.map(s => `<option value="${s.id}">${esc(s.name)}</option>`).join(''); if (v) sel.value = v;
}
async function loadAds() {
  await fillStoreSelect($('#upStore'));
  const d = await api(`/api/ads/spend?from=${state.from}&to=${state.to}&currency=${state.currency}`);
  const cur = d.currency;
  $('#adsKpis').innerHTML = [
    ['Spend in period', fmtMoney(d.totals.spend, cur)],
    [`Last 7 days (${d.last7.from.slice(5)} → ${d.last7.to.slice(5)})`, fmtMoney(d.totals.last7, cur)],
    ['Avg. per day', fmtMoney(d.totals.spend / d.series.length, cur)],
    ['Campaigns', fmtNum(d.campaigns.length)],
  ].map(([l, v]) => `<div class="card kpi"><div class="label">${l}</div><div class="value">${v}</div></div>`).join('');
  barChart('chAds', d.series.map(x => x.day), d.series.map(x => x.spend), '--series-2');
  $('#anoms').innerHTML = d.anomalies.length ? `<p><b>Spend spikes</b> (over 1.5× the previous 7-day average):</p>` + d.anomalies.map(a => `<span class="flag">${a.day}: ${fmtMoney(a.spend, cur)} vs avg ${fmtMoney(a.avg7, cur)} (+${a.pct}%)</span>`).join('') : '';
  renderTable($('#tblAdsStores'), [
    { k: 'name', label: 'Store' }, { k: 'spend', label: 'Spend', n: 1, fmt: v => fmtMoney(v, cur) },
    { k: 'last7', label: 'Last 7 days', n: 1, fmt: v => fmtMoney(v, cur) }, { k: 'avg_daily', label: 'Per day', n: 1, fmt: v => fmtMoney(v, cur) },
    { k: 'conversions', label: 'Google conv.', n: 1, fmt: v => fmtNum(v, 1) }, { k: 'conv_value', label: 'Google value', n: 1, fmt: v => fmtMoney(v, cur) },
  ], d.stores, { sortKey: 'spend' });
  renderTable($('#tblCampaigns'), [
    { k: 'campaign', label: 'Campaign', html: r => `${esc(r.campaign)}<div class="muted small">${esc(r.store)}</div>` },
    { k: 'spend', label: 'Spend', n: 1, fmt: v => fmtMoney(v, cur) }, { k: 'clicks', label: 'Clicks', n: 1, fmt: v => fmtNum(v) },
    { k: 'conv', label: 'Conv.', n: 1, fmt: v => fmtNum(v, 1) }, { k: 'roas', label: 'Google ROAS', n: 1, fmt: v => v == null ? '–' : fmtNum(v, 2) },
  ], d.campaigns, { sortKey: 'spend', empty: 'Upload a report segmented by Day that includes a Campaign column.' });
  renderTable($('#tblAdsProducts'), [
    { k: 'title', label: 'Product', html: r => `${esc(r.title || r.key)}<div class="muted small">${esc(r.store)} · ${esc(r.period)}</div>` },
    { k: 'cost', label: 'Spend', n: 1, fmt: v => fmtMoney(v, cur, 2) }, { k: 'clicks', label: 'Clicks', n: 1, fmt: v => fmtNum(v) },
    { k: 'conversions', label: 'Conv.', n: 1, fmt: v => fmtNum(v, 1) },
  ], d.products, { sortKey: 'cost', empty: 'Upload a Google Ads products report.' });
  const ups = await api('/api/ads/uploads');
  renderTable($('#tblUploads'), [
    { k: 'id', label: '#', n: 1 }, { k: 'store_name', label: 'Store' }, { k: 'account_label', label: 'Account' },
    { k: 'kind', label: 'Type', fmt: v => v === 'products' ? 'Product report' : 'Daily' },
    { k: 'date_from', label: 'Period', html: r => r.date_from ? `${r.date_from} → ${r.date_to}` : '<span style="color:var(--critical)">unknown: set dates</span>' },
    { k: 'currency', label: 'Cur.' }, { k: 'rows', label: 'Rows', n: 1 },
    { k: 'cost', label: 'Spend', n: 1, html: r => fmtMoney((r.cost_p || 0) + (r.cost_d || 0), r.currency || 'USD', 2) },
    { k: 'uploaded_at', label: 'Uploaded', fmt: v => (v || '').slice(0, 16) },
    { k: 'x', label: '', html: r => `${r.kind === 'products' ? `<button class="btn" data-ana="${r.id}">Stop rules</button> ` : ''}<button class="btn" data-editup="${r.id}">Dates</button> <button class="btn danger" data-delup="${r.id}">Delete</button>` },
  ], ups, { sortKey: 'id' });
}
$('#tblUploads').onclick = async e => {
  const b = e.target;
  if (b.dataset.ana) { showTab('rules'); setTimeout(() => { $('#anaUpload').value = b.dataset.ana; runAnalysis(); }, 300); }
  if (b.dataset.delup && confirm('Delete this upload?')) { await api(`/api/ads/uploads/${b.dataset.delup}`, { method: 'DELETE' }); loadAds(); }
  if (b.dataset.editup) {
    const f = prompt('Start date (YYYY-MM-DD)'); if (!f) return; const t = prompt('End date (YYYY-MM-DD)'); if (!t) return;
    await api(`/api/ads/uploads/${b.dataset.editup}`, { method: 'PATCH', body: { date_from: f, date_to: t } }); loadAds();
  }
};
$('#upBtn').onclick = async () => {
  const files = [...$('#upFile').files];
  if (!files.length) return toast('Choose a CSV file first');
  if (!$('#upStore').value) return toast('Connect a store first');
  $('#upBtn').disabled = true;
  const msgs = [];
  try {
    for (const f of files) {
      const buf = new Uint8Array(await f.arrayBuffer());
      let bin = ''; for (let i = 0; i < buf.length; i += 0x8000) bin += String.fromCharCode.apply(null, buf.subarray(i, i + 0x8000));
      try {
        const r = await api('/api/ads/upload', { method: 'POST', body: { store_id: $('#upStore').value, account_label: $('#upLabel').value, currency: $('#upCur').value, filename: f.name, data_base64: btoa(bin) } });
        msgs.push(`${f.name}: ${r.kind === 'products' ? 'product report' : 'daily report'}, ${r.rows} rows, ${r.range.from ? `${r.range.from} → ${r.range.to}` : r.range.allTime ? 'ALL TIME: re-export with dates' : 'no date range found: set it'} (${r.currency})`);
      } catch (e) { msgs.push(`${f.name}: ${e.message}`); }
    }
  } finally { $('#upBtn').disabled = false; }
  $('#upMsg').innerHTML = msgs.map(esc).join('<br>');
  $('#upFile').value = '';
  loadAds();
};

// ---------- stop rules ----------
async function loadRulesTab() {
  const ups = (await api('/api/ads/uploads')).filter(u => u.kind === 'products');
  const sel = $('#anaUpload'); const v = sel.value;
  sel.innerHTML = ups.length ? ups.map(u => `<option value="${u.id}">#${u.id} · ${esc(u.store_name)} · ${esc(u.account_label)} · ${u.date_from || '?'} → ${u.date_to || '?'} · ${esc(u.filename)}</option>`).join('') : '<option value="">Upload a Google Ads product report first</option>';
  if (v) sel.value = v;
}
$('#anaRun').onclick = () => runAnalysis();
const statusClass = s => s.startsWith('STOP') ? 'stop' : s === 'OK' ? 'ok' : s === 'Testing' ? 'test' : 'none';
let lastAna = null;
async function runAnalysis() {
  const id = $('#anaUpload').value; if (!id) return;
  $('#anaOut').innerHTML = '<div class="card empty">Analysing…</div>';
  let a;
  try { a = await api(`/api/analysis/${id}`); } catch (e) { $('#anaOut').innerHTML = `<div class="card empty">${esc(e.message)}</div>`; return; }
  lastAna = a;
  const s = a.summary, cur = a.ads_currency;
  const stops = a.products.filter(p => p.status.startsWith('STOP'));
  const ids = [...new Set(stops.flatMap(p => p.item_ids))];
  const icon = { ok: '✓', warn: '!', error: '✕', info: 'i' };
  const flagged = a.products.filter(p => p.flags.length);
  $('#anaOut').innerHTML = `
  <div class="grid kpis">
    ${[['Ad spend', fmtMoney(s.spend, cur, 2)], ['Shopify revenue (same dates)', fmtMoney(s.revenue, cur, 2)], ['ROAS (Shopify)', fmtNum(s.roas, 2)], ['Google ROAS', fmtNum(s.google_roas, 2)],
       ['STOP products', `${s.stop_count} <span class="muted small">/ ${s.products}</span>`], ['Spend on STOP products', fmtMoney(s.stop_spend, cur, 2)],
       ['Click → order rate', `${fmtNum(s.click_to_order_rate, 2)}%`], ['Break-even ROAS', s.break_even_roas ? fmtNum(s.break_even_roas, 2) : '<span class="muted small">set margin</span>']]
      .map(([l, v]) => `<div class="card kpi"><div class="label">${l}</div><div class="value">${v}</div></div>`).join('')}
  </div>
  <div class="grid two">
    <div class="card"><h3>Checks before trusting the list <span class="sub">${esc(a.store.name)} · ${a.period.from} → ${a.period.to}</span></h3>
      ${a.checks.map(c => `<div class="check ${c.level}"><div class="ic">${icon[c.level] || '•'}</div><div><b>${esc(c.title)}</b><div class="small muted">${esc(c.detail)}</div></div></div>`).join('')}</div>
    <div class="card"><h3>Recommendations</h3>
      <div class="small">${a.insights.map(i => `<p>${esc(i)}</p>`).join('')}</div>
      <p class="small muted">Status counts: ${Object.entries(s.by_status).map(([k, v]) => `${esc(k)} ${v}`).join(' · ')}</p>
      <p><a class="btn primary" style="text-decoration:none;display:inline-block" href="/api/analysis/${a.upload.id}/xlsx">Download ${esc(a.store.name)}_stop_rules.xlsx</a></p>
    </div>
  </div>
  <div class="grid two">
    <div class="card"><h3>Item IDs to exclude <span class="sub">${ids.length} IDs, paste into the campaign's product exclusion</span></h3>
      <textarea class="ids" readonly>${esc(ids.join('\n'))}</textarea>
      <p><button class="btn" id="copyIds">Copy</button> <button class="btn" id="markEx">I applied these exclusions</button>
      <span class="muted small">Marking lets the next run flag products that keep spending.</span></p></div>
    <div class="card"><h3>Needs a look before acting <span class="sub">${flagged.length}</span></h3>
      <div class="table-wrap" style="max-height:260px">${flagged.length ? flagged.map(p => `<div class="check warn"><div class="ic">!</div><div><b>${esc(p.title)}</b> <span class="pill ${statusClass(p.status)}">${esc(p.status)}</span>${p.flags.map(f => `<span class="flag">${esc(f)}</span>`).join('')}</div></div>`).join('') : '<div class="empty">Nothing flagged</div>'}</div></div>
  </div>
  <div class="card">
    <h3>All advertised products</h3>
    <div class="filters"><div class="seg" id="anaFilter"><button data-f="all" class="on">All</button><button data-f="STOP">STOP</button><button data-f="Testing">Testing</button><button data-f="OK">OK</button></div>
    <input id="anaSearch" placeholder="Search…"></div>
    <div class="table-wrap"><table id="tblAna"></table></div>
    <p class="muted small">Revenue = Shopify total sales with refunds added back, same dates, converted to ${cur}. Evidence = probability of 0 sales by chance at this account's click→order rate (P(0) = (1−p)<sup>clicks</sup>; "strong" means under 5%). Advisory only: your rules decide the status.</p>
  </div>`;
  $('#copyIds').onclick = () => { navigator.clipboard.writeText(ids.join('\n')); toast(`${ids.length} item IDs copied`); };
  $('#markEx').onclick = async () => { if (!confirm(`Record ${ids.length} item IDs as excluded today?`)) return; const r = await api(`/api/analysis/${a.upload.id}/mark-excluded`, { method: 'POST', body: { item_ids: ids } }); toast(`${r.marked} item IDs recorded`); };
  let filter = 'all';
  const draw = () => {
    const q = ($('#anaSearch').value || '').toLowerCase();
    const rows = a.products.filter(p => (filter === 'all' || p.status.startsWith(filter)) && (!q || p.title.toLowerCase().includes(q) || p.item_ids.some(i => i.includes(q))));
    renderTable($('#tblAna'), [
      { k: 'status', label: 'Status', html: p => `<span class="pill ${statusClass(p.status)}">${esc(p.status)}</span>${p.tier ? `<div class="muted small">${esc(p.tier)}</div>` : ''}` },
      { k: 'title', label: 'Product', html: p => `${esc(p.title)}<div class="muted small mono">${esc(p.item_ids.length > 1 ? `${p.item_ids.length} item IDs` : p.item_ids[0])}${p.markets.length ? ' · ' + esc(p.markets.join(', ')) : ''}</div>${p.reasons.map(r => `<span class="reason">${esc(r)}</span>`).join('')}${p.flags.map(f => `<span class="flag">${esc(f)}</span>`).join('')}` },
      { k: 'cost', label: 'Spend', n: 1, fmt: v => fmtMoney(v, cur, 2) },
      { k: 'impressions', label: 'Impr.', n: 1, fmt: v => fmtNum(v) }, { k: 'clicks', label: 'Clicks', n: 1, fmt: v => fmtNum(v) },
      { k: 'ctr', label: 'CTR', n: 1, fmt: v => `${fmtNum(v, 2)}%` }, { k: 'cpc', label: 'CPC', n: 1, fmt: v => fmtMoney(v, cur, 2) },
      { k: 'conversions', label: 'G. conv.', n: 1, fmt: v => fmtNum(v, 1) }, { k: 'orders', label: 'Orders', n: 1 },
      { k: 'revenue', label: 'Revenue', n: 1, fmt: v => fmtMoney(v, cur, 2) },
      { k: 'roas', label: 'ROAS', n: 1, fmt: v => v == null ? '–' : fmtNum(v, 2) }, { k: 'google_roas', label: 'G. ROAS', n: 1, fmt: v => v == null ? '–' : fmtNum(v, 2) },
      { k: 'p0', label: 'Evidence', n: 1, fmt: (v, p) => p.evidence ? `${p.evidence} (${Math.round(v * 100)}%)` : '' },
    ], rows, { sortKey: 'cost' });
  };
  $('#anaFilter').onclick = e => { if (!e.target.dataset.f) return; filter = e.target.dataset.f; $$('#anaFilter button').forEach(b => b.classList.toggle('on', b === e.target)); draw(); };
  $('#anaSearch').oninput = draw;
  draw();
}

// ---------- stores ----------
async function loadFlowmail() {
  const d = await api('/api/flowmail/stores').catch(e => ({ enabled: true, error: e.message, stores: [] }));
  $('#fmCard').classList.toggle('hidden', !d.enabled);
  if (!d.enabled) return;
  if (d.error) { $('#tblFm').innerHTML = `<tr><td class="empty">${esc(d.error)}</td></tr>`; return; }
  renderTable($('#tblFm'), [
    { k: 'pick', label: '', html: s => s.imported ? '✓' : `<input type="checkbox" data-fm="${esc(s.id)}" ${s.status !== 'uninstalled' && s.has_orders ? 'checked' : 'disabled'}>` },
    { k: 'name', label: 'Store', html: s => `<b>${esc(s.name)}</b><div class="muted small mono">${esc(s.shop_domain)}</div>` },
    { k: 'status', label: 'flowmail status' },
    { k: 'scopes', label: 'Access', html: s => `${s.has_orders ? 'orders ✓' : '<span style="color:var(--critical)">no read_orders</span>'} · ${s.has_all_orders ? 'full history' : '60 days'}` },
    { k: 'imported', label: 'In Ads Board', fmt: v => v ? 'imported' : '' },
  ], d.stores, { empty: 'No stores in flowmail.' });
}
$('#fmImport').onclick = async () => {
  const ids = $$('[data-fm]').filter(c => c.checked).map(c => c.dataset.fm);
  if (!ids.length) return toast('Nothing selected');
  $('#fmImport').disabled = true; $('#fmMsg').textContent = 'Connecting…';
  try {
    const r = await api('/api/flowmail/import', { method: 'POST', body: { ids } });
    $('#fmMsg').innerHTML = r.results.map(x => x.error ? `<span style="color:var(--critical)">${esc(x.name)}: ${esc(x.error)}</span>` : `${esc(x.name)} ✓ (${esc(x.currency)}, syncing ${x.history_days} days)`).join('<br>');
    loadStores();
  } catch (e) { $('#fmMsg').textContent = e.message; }
  finally { $('#fmImport').disabled = false; }
};
async function loadStores() {
  loadFlowmail();
  const ss = await api('/api/stores'); state.stores = ss;
  renderTable($('#tblStoreList'), [
    { k: 'name', label: 'Store', html: s => `<b>${esc(s.name)}</b><div class="muted small mono">${esc(s.domain)}</div>` },
    { k: 'currency', label: 'Currency', html: s => `${esc(s.currency || '?')} <span class="muted small">ads: ${esc(s.ads_currency)}</span>` },
    { k: 'auth_type', label: 'Connection', fmt: v => v === 'flowmail' ? 'via flowmail' : v === 'client' ? 'Dev Dashboard app' : 'token' },
    { k: 'item_country', label: 'Item ID', fmt: v => v || '–' },
    { k: 'margin_pct', label: 'Margin', fmt: v => v ? `${v}%` : '–' },
    { k: 'orders', label: 'Orders synced', html: s => `${fmtNum(s.orders.n)}<div class="muted small">${s.orders.mn || ''} → ${s.orders.mx || ''}</div>` },
    { k: 'sync_status', label: 'Sync', html: s => `<span class="status-dot ${s.sync_status === 'ok' ? 'ok' : s.sync_status === 'error' ? 'error' : 'syncing'}"></span>${esc(s.sync_status || 'never')}<div class="muted small">${esc((s.last_sync || '').slice(0, 16).replace('T', ' '))}</div>${s.sync_error ? `<div class="small" style="color:var(--critical)">${esc(s.sync_error.slice(0, 160))}</div>` : ''}` },
    { k: 'x', label: '', html: s => `<button class="btn" data-sync="${s.id}">Sync</button> <button class="btn" data-full="${s.id}">Full resync</button> <button class="btn" data-edit="${s.id}">Edit</button> <button class="btn danger" data-del="${s.id}">Remove</button>` },
  ], ss, { empty: 'No stores yet: connect one below.' });
  if (ss.some(s => (s.sync_status || '').startsWith('syncing'))) setTimeout(() => state.tab === 'stores' && loadStores(), 4000);
}
$('#tblStoreList').onclick = async e => {
  const b = e.target;
  if (b.dataset.sync) { await api(`/api/stores/${b.dataset.sync}/sync`, { method: 'POST' }); toast('Sync started'); setTimeout(loadStores, 800); }
  if (b.dataset.full) { await api(`/api/stores/${b.dataset.full}/sync?full=1`, { method: 'POST' }); toast('Full resync started'); setTimeout(loadStores, 800); }
  if (b.dataset.del && confirm('Remove this store and all its synced data?')) { await api(`/api/stores/${b.dataset.del}`, { method: 'DELETE' }); loadStores(); }
  if (b.dataset.edit) {
    const s = state.stores.find(x => x.id == b.dataset.edit);
    $('#sfId').value = s.id; $('#sfName').value = s.name; $('#sfDomain').value = s.domain; $('#sfDomain').disabled = true;
    $('#sfAuth').value = s.auth_type; $('#sfAuth').onchange(); $('#sfCountry').value = s.item_country || ''; $('#sfAdsCur').value = s.ads_currency || 'USD';
    $('#sfMargin').value = s.margin_pct || ''; $('#sfBackfill').value = s.backfill_days || 120;
    $('#storeFormTitle').textContent = `Edit ${s.name} (leave credentials empty to keep them)`; $('#sfSave').textContent = 'Save'; $('#sfCancel').classList.remove('hidden');
    $('#sfName').scrollIntoView({ behavior: 'smooth' });
  }
};
$('#sfAuth').onchange = () => { const c = $('#sfAuth').value === 'client'; $$('.sf-client').forEach(x => x.classList.toggle('hidden', !c)); $$('.sf-token').forEach(x => x.classList.toggle('hidden', c)); };
function resetStoreForm() {
  ['#sfId', '#sfName', '#sfDomain', '#sfClientId', '#sfClientSecret', '#sfToken', '#sfCountry', '#sfMargin'].forEach(s => $(s).value = '');
  $('#sfDomain').disabled = false; $('#sfBackfill').value = 120; $('#storeFormTitle').textContent = 'Connect a store'; $('#sfSave').textContent = 'Test & connect'; $('#sfCancel').classList.add('hidden');
}
$('#sfCancel').onclick = resetStoreForm;
$('#sfSave').onclick = async () => {
  const body = { name: $('#sfName').value, domain: $('#sfDomain').value, auth_type: $('#sfAuth').value, client_id: $('#sfClientId').value, client_secret: $('#sfClientSecret').value, token: $('#sfToken').value, item_country: $('#sfCountry').value, ads_currency: $('#sfAdsCur').value, margin_pct: $('#sfMargin').value, backfill_days: $('#sfBackfill').value };
  $('#sfMsg').textContent = 'Testing connection…'; $('#sfSave').disabled = true;
  try {
    if ($('#sfId').value) { await api(`/api/stores/${$('#sfId').value}`, { method: 'PATCH', body }); $('#sfMsg').textContent = 'Saved.'; }
    else { const r = await api('/api/stores', { method: 'POST', body }); $('#sfMsg').textContent = `Connected to ${r.shop.name} (${r.shop.currencyCode}). Syncing orders in the background…`; }
    resetStoreForm(); loadStores();
  } catch (e) { $('#sfMsg').innerHTML = `<span style="color:var(--critical)">${esc(e.message)}</span>`; }
  finally { $('#sfSave').disabled = false; }
};
$('#syncAll').onclick = async () => { await api('/api/sync-all', { method: 'POST' }); toast('Syncing all stores'); setTimeout(loadStores, 800); };

// ---------- settings ----------
const RULE_LABELS = {
  zero_clicks: '0 sales: STOP if clicks greater than', zero_impr: '0 sales: impressions greater than…', zero_ctr: '…and CTR below (%)',
  zero_spend: '0 sales: STOP if spend greater than', zero_cpc: '0 sales: CPC above…', zero_cpc_clicks: '…with clicks greater than',
  min_roas: 'Has sales: STOP if ROAS below', close_roas: 'Bid-cut zone starts at ROAS', close_orders: 'Bid-cut zone: min orders',
  ok_high_cpc: 'OK products: flag CPC above', display_currency: 'Default dashboard currency',
};
async function loadSettings() {
  const r = await api('/api/rules');
  $('#rulesForm').innerHTML = Object.entries(RULE_LABELS).map(([k, l]) => `<label>${l}${k === 'display_currency' ? `<select data-rule="${k}"><option ${r[k] === 'EUR' ? 'selected' : ''}>EUR</option><option ${r[k] === 'USD' ? 'selected' : ''}>USD</option></select>` : `<input type="number" step="any" data-rule="${k}" value="${r[k]}">`}</label>`).join('');
  const ex = await api('/api/exclusions');
  renderTable($('#tblExcl'), [
    { k: 'store', label: 'Store' }, { k: 'item_id', label: 'Item ID', html: e => `<span class="mono">${esc(e.item_id)}</span>` },
    { k: 'excluded_at', label: 'Recorded', fmt: v => (v || '').slice(0, 16) },
    { k: 'x', label: '', html: e => `<button class="btn danger" data-unex="${e.store_id}|${esc(e.item_id)}">Remove</button>` },
  ], ex, { empty: 'None recorded yet.' });
}
$('#tblExcl').onclick = async e => { const v = e.target.dataset.unex; if (!v) return; const [store_id, item_id] = v.split('|'); await api('/api/exclusions', { method: 'DELETE', body: { store_id, item_id } }); loadSettings(); };
$('#rulesSave').onclick = async () => {
  const body = {}; $$('[data-rule]').forEach(i => body[i.dataset.rule] = i.value);
  const r = await api('/api/rules', { method: 'PUT', body });
  state.currency = r.display_currency; $$('#curseg button').forEach(b => b.classList.toggle('on', b.dataset.c === state.currency));
  $('#rulesMsg').textContent = 'Saved. Re-run analyses to apply.';
};

// ---------- init ----------
(async () => {
  try { const r = await api('/api/rules'); state.currency = r.display_currency || 'EUR'; $$('#curseg button').forEach(b => b.classList.toggle('on', b.dataset.c === state.currency)); } catch {}
  setRange('30');
  state.stores = await api('/api/stores').catch(() => []);
  showTab(state.stores.length ? 'overview' : 'stores');
})();
