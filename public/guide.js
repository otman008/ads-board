// Report guide: which Google Ads exports to upload and exactly how to extract them.
window.REPORT_GUIDE = `
<h3 style="font-size:17px">Which reports to upload, and how to export them</h3>
<p class="small muted">Shopify data is pulled live, so you only export from Google Ads. Upload each file in the <b>Google Ads</b> tab and pick the store that account advertises. The report type is detected from the columns. Do one export per Google Ads account. Both <b>CSV</b> and <b>CSV (Excel)</b> work, and the currency column is optional (you pick the account currency when uploading).</p>

<h3>The easiest way: Report editor (one recipe per report)</h3>
<p class="small">In Google Ads, open <b>Insights and reports → Report editor → + Custom → Table</b>. Drag in the <b>rows</b> and <b>columns</b> listed below, set the date range, then click <b>Download → CSV</b>. Click <b>Save</b> to reuse it, or <b>Schedule</b> to have it emailed to you daily, weekly or monthly so you only drag the file in here.</p>

<table>
<thead><tr><th>Report</th><th>Rows (dimensions)</th><th>Columns (metrics)</th><th>Date range</th><th>Used for</th></tr></thead>
<tbody>
<tr><td><b>1. Products</b><br><span class="muted small">required for stop rules</span></td>
<td>Item ID, Product title<br><span class="muted small">optional: <b>Month</b> or <b>Day</b> for spend by product over time</span></td>
<td>Impr., Clicks, Cost, Avg. CPC, Conversions, Conv. value</td>
<td>A fixed period such as <i>Last 30 days</i> or <i>Last month</i>. <b>Never "All time"</b> without a Month/Day row (stop rules need exact dates). With a Month row, "All time" is fine.</td>
<td>Stop rules, item IDs to exclude, spend by product, product ROAS</td></tr>
<tr><td><b>2. Campaigns by day / month</b></td>
<td>Campaign, Campaign type, <b>Day</b> (or <b>Week</b> / <b>Month</b>)</td>
<td>Budget, Impr., Clicks, Cost, Conversions, Conv. value, Search impr. share, Search lost IS (budget), Search lost IS (rank)</td>
<td><b>Day</b>: last 30–90 days (re-upload weekly; newer files replace older days).<br><b>Month</b>: All time.</td>
<td>Daily / weekly / monthly spend, last 7 days, blended ROAS, campaign SCALE/REDUCE, spend spikes</td></tr>
<tr><td><b>3. Search terms</b></td>
<td>Search term, Match type, Added/Excluded, Campaign, Ad group, Keyword</td>
<td>Impr., Clicks, Cost, Conversions, Conv. value</td>
<td>Last 30–90 days</td>
<td>Negative keyword candidates (with statistical evidence), n-gram negatives, converting terms to add as exact match</td></tr>
<tr><td><b>4. Keywords</b><br><span class="muted small">Search campaigns</span></td>
<td>Keyword, Match type, Campaign, Ad group, Status</td>
<td>Quality Score, Exp. CTR, Ad relevance, Landing page exp., Impr., Clicks, Cost, Conversions, Conv. value</td>
<td>Last 30–90 days</td>
<td>Wasted keywords, low-ROAS keywords to bid down, Quality Score diagnostics</td></tr>
<tr><td><b>5. Device</b></td><td>Device <span class="muted small">(+ Campaign optional)</span></td><td>Impr., Clicks, Cost, Conversions, Conv. value</td><td>Last 90 days</td><td>Device bid adjustments</td></tr>
<tr><td><b>6. Location</b></td><td>Country/Territory (User location) <span class="muted small">or Region / City</span></td><td>Impr., Clicks, Cost, Conversions, Conv. value</td><td>Last 90 days</td><td>Markets losing money (e.g. a UK market in a multi-market feed), location exclusions</td></tr>
<tr><td><b>7. Day of week</b></td><td>Day of the week</td><td>Impr., Clicks, Cost, Conversions, Conv. value</td><td>Last 90 days</td><td>Ad schedule adjustments</td></tr>
<tr><td><b>8. Hour of day</b></td><td>Hour of the day</td><td>Impr., Clicks, Cost, Conversions, Conv. value</td><td>Last 90 days</td><td>Dayparting</td></tr>
</tbody></table>

<h3 style="margin-top:20px">Without the Report editor (table downloads)</h3>
<ul class="small">
<li><b>Products:</b> <i>Campaigns → Products</i> (Shopping / Performance Max), set the date range, choose the columns above under <i>Columns → Modify columns</i>, then click the download icon → CSV. For monthly data use <i>Segment → Time → Month</i>.</li>
<li><b>Campaigns:</b> <i>Campaigns → Campaigns</i>, then <i>Segment → Time → Day</i> (or Month), then download.</li>
<li><b>Search terms:</b> <i>Campaigns → Insights and reports → Search terms</i>, then download.</li>
<li><b>Keywords:</b> <i>Campaigns → Audiences, keywords and content → Search keywords</i>. Add the Quality Score columns, then download.</li>
<li><b>Device / Location / Time:</b> <i>Insights and reports → When and where ads showed</i> (Devices, Locations, Day &amp; hour), then download.</li>
</ul>

<h3 style="margin-top:20px">Shopify history (only if a store shows "Shopify history missing")</h3>
<p class="small">Without the <code>read_all_orders</code> access scope, Shopify only gives apps the last 60 days of orders. For older periods, upload Shopify's own report:</p>
<ul class="small">
<li><b>Store totals:</b> Shopify admin → <i>Analytics → Reports → Total sales over time</i>. Set the dates, group by <b>Day</b> or <b>Month</b>, keep the columns Orders, Gross sales, Discounts, Returns / Sales reversals, Net sales, Shipping charges, Taxes, Total sales. Then <i>Export → CSV</i>.</li>
<li><b>By product</b> (stop rules on old periods): same report, but in the ShopifyQL editor change <code>TIMESERIES month</code> to <code>GROUP BY product_id, product_title</code> (or add <code>month</code> to also slice by month). Export with the <b>exact same dates</b> as the Google Ads product report, and keep Shopify's file name (it contains the dates).</li>
<li>Upload in the Google Ads tab and pick the store. These numbers then fill every day before the API window.</li>
</ul>

<h3 style="margin-top:20px">Suggested routine</h3>
<table>
<thead><tr><th>When</th><th>Upload</th><th>Then</th></tr></thead>
<tbody>
<tr><td><b>Weekly</b> (e.g. Monday)</td><td>Products (last 30 days) · Campaigns by Day (last 30 days) · Search terms (last 30 days)</td><td>Stop rules → paste item IDs → click "I applied these exclusions". Analysis &amp; AI → add negatives.</td></tr>
<tr><td><b>Monthly</b> (1st–3rd)</td><td>Products by Month (All time) · Campaigns by Month (All time) · Keywords, Device, Location, Day of week, Hour (last 90 days)</td><td>Monthly tab review · Analysis &amp; AI report for last month · budget moves between campaigns and stores.</td></tr>
</tbody></table>

<h3 style="margin-top:20px">Good to know</h3>
<ul class="small">
<li>Conversion lag: the last 7–14 days are always incomplete in Google. Shopify revenue is real-time, so product ROAS here is more reliable than Google ROAS for recent days.</li>
<li>Multi-market feeds: the same item ID can appear once per market. The app adds markets up per product, and excluding an item ID excludes it in every market.</li>
<li>SKU-based feeds (item IDs that aren't <code>shopify_…</code>) are matched to Shopify by SKU automatically.</li>
<li>Re-uploading the same period is safe for campaign reports (newer files replace older rows). For other reports the newest upload covering the period is used.</li>
</ul>`;
