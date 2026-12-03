// SQLite storage. On Railway, DATA_DIR points at a mounted volume so data survives redeploys.
const path = require('path');
const fs = require('fs');
const Database = require('better-sqlite3');

const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, '..', 'data');
fs.mkdirSync(DATA_DIR, { recursive: true });
const db = new Database(path.join(DATA_DIR, 'adsboard.db'));
db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');

db.exec(`
CREATE TABLE IF NOT EXISTS stores (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  domain TEXT NOT NULL UNIQUE,          -- xxx.myshopify.com
  auth_type TEXT NOT NULL,              -- 'token' | 'client'
  enc_token TEXT, enc_client_id TEXT, enc_client_secret TEXT,
  currency TEXT, timezone TEXT,
  item_country TEXT,                    -- e.g. de, us, gb (from Google item IDs)
  ads_currency TEXT DEFAULT 'USD',
  margin_pct REAL,                      -- optional gross margin %, for break-even ROAS
  backfill_days INTEGER DEFAULT 120,
  last_sync TEXT, sync_status TEXT, sync_error TEXT,
  created_at TEXT DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS products (
  store_id INTEGER, id TEXT, title TEXT, status TEXT,
  PRIMARY KEY (store_id, id)
);
CREATE TABLE IF NOT EXISTS orders (
  store_id INTEGER, id TEXT, name TEXT, created_at TEXT, day TEXT,
  currency TEXT, cancelled INTEGER DEFAULT 0,
  gross REAL DEFAULT 0, discounts REAL DEFAULT 0, shipping REAL DEFAULT 0,
  taxes REAL DEFAULT 0, total_sales REAL DEFAULT 0, taxes_included INTEGER,
  PRIMARY KEY (store_id, id)
);
CREATE INDEX IF NOT EXISTS ix_orders_day ON orders(store_id, day);
CREATE TABLE IF NOT EXISTS order_lines (
  store_id INTEGER, order_id TEXT, line_id TEXT, day TEXT,
  product_id TEXT, variant_id TEXT, sku TEXT, title TEXT,
  qty INTEGER, gross REAL, discounts REAL, taxes REAL, total_sales REAL,
  PRIMARY KEY (store_id, line_id)
);
CREATE INDEX IF NOT EXISTS ix_lines_day ON order_lines(store_id, day);
CREATE INDEX IF NOT EXISTS ix_lines_prod ON order_lines(store_id, product_id);
CREATE TABLE IF NOT EXISTS refunds (
  store_id INTEGER, id TEXT, order_id TEXT, day TEXT,
  total REAL, shipping REAL,
  PRIMARY KEY (store_id, id)
);
CREATE INDEX IF NOT EXISTS ix_refunds_day ON refunds(store_id, day);
CREATE TABLE IF NOT EXISTS refund_lines (
  store_id INTEGER, refund_id TEXT, order_id TEXT, line_id TEXT, day TEXT,
  product_id TEXT, sku TEXT, qty INTEGER, amount REAL
);
CREATE INDEX IF NOT EXISTS ix_rlines_day ON refund_lines(store_id, day);
CREATE TABLE IF NOT EXISTS fx_rates (
  day TEXT, currency TEXT, rate REAL,   -- 1 EUR = rate <currency>
  PRIMARY KEY (day, currency)
);
CREATE TABLE IF NOT EXISTS ads_uploads (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  store_id INTEGER, account_label TEXT, kind TEXT,  -- 'products' | 'daily'
  date_from TEXT, date_to TEXT, currency TEXT, filename TEXT,
  rows INTEGER, uploaded_at TEXT DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS ads_products (
  upload_id INTEGER, item_id TEXT, title TEXT, product_key TEXT, market TEXT,
  impressions REAL, clicks REAL, cost REAL, conversions REAL, conv_value REAL
);
CREATE INDEX IF NOT EXISTS ix_adsp ON ads_products(upload_id);
CREATE TABLE IF NOT EXISTS ads_daily (
  upload_id INTEGER, store_id INTEGER, day TEXT, campaign TEXT,
  cost REAL, clicks REAL, impressions REAL, conversions REAL, conv_value REAL
);
CREATE INDEX IF NOT EXISTS ix_adsd ON ads_daily(store_id, day);
CREATE TABLE IF NOT EXISTS exclusions (
  store_id INTEGER, item_id TEXT, excluded_at TEXT DEFAULT (datetime('now')), upload_id INTEGER,
  PRIMARY KEY (store_id, item_id)
);
CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT);
`);
// v2: stores can borrow flowmail's Shopify connection
const cols = db.prepare('PRAGMA table_info(stores)').all().map(c => c.name);
if (!cols.includes('flowmail_id')) db.exec('ALTER TABLE stores ADD COLUMN flowmail_id TEXT');

// v3: more report types, time-segmented product rows, AI reports
const addCol = (table, col, type) => {
  if (!db.prepare(`PRAGMA table_info(${table})`).all().some(c => c.name === col)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${col} ${type}`);
};
addCol('ads_products', 'day', 'TEXT');          // segment start (day/week/month) or NULL = whole upload period
addCol('ads_products', 'grain', 'TEXT');
addCol('ads_daily', 'grain', "TEXT DEFAULT 'day'");
addCol('ads_daily', 'campaign_type', 'TEXT');
addCol('ads_daily', 'budget', 'REAL');
addCol('ads_daily', 'search_is', 'REAL');
addCol('ads_daily', 'lost_is_budget', 'REAL');
addCol('ads_daily', 'lost_is_rank', 'REAL');
addCol('stores', 'history_from', 'TEXT');       // first day with complete API order history
addCol('stores', 'has_all_orders', 'INTEGER');
db.exec(`
CREATE TABLE IF NOT EXISTS shopify_history (     -- Shopify "Total sales over time" CSV imports (exact report numbers)
  upload_id INTEGER, store_id INTEGER, day TEXT, grain TEXT, product_id TEXT, sku TEXT, title TEXT,
  orders REAL, gross REAL, discounts REAL, reversals REAL, net REAL, shipping REAL, taxes REAL, total_sales REAL
);
CREATE INDEX IF NOT EXISTS ix_sh ON shopify_history(store_id, day);
CREATE TABLE IF NOT EXISTS ads_search_terms (
  upload_id INTEGER, term TEXT, match_type TEXT, campaign TEXT, ad_group TEXT, keyword TEXT, added TEXT,
  impressions REAL, clicks REAL, cost REAL, conversions REAL, conv_value REAL
);
CREATE INDEX IF NOT EXISTS ix_st ON ads_search_terms(upload_id);
CREATE TABLE IF NOT EXISTS ads_keywords (
  upload_id INTEGER, keyword TEXT, match_type TEXT, campaign TEXT, ad_group TEXT, status TEXT,
  qs REAL, exp_ctr TEXT, ad_rel TEXT, lp_exp TEXT,
  impressions REAL, clicks REAL, cost REAL, conversions REAL, conv_value REAL
);
CREATE INDEX IF NOT EXISTS ix_kw ON ads_keywords(upload_id);
CREATE TABLE IF NOT EXISTS ads_segments (
  upload_id INTEGER, dimension TEXT, value TEXT, campaign TEXT,
  impressions REAL, clicks REAL, cost REAL, conversions REAL, conv_value REAL
);
CREATE INDEX IF NOT EXISTS ix_seg ON ads_segments(upload_id);
CREATE TABLE IF NOT EXISTS ai_reports (
  id INTEGER PRIMARY KEY AUTOINCREMENT, created_at TEXT DEFAULT (datetime('now')),
  scope TEXT, title TEXT, params TEXT, model TEXT, content TEXT
);
`);

const DEFAULT_RULES = {
  zero_clicks: 30,          // more than N clicks and 0 sales
  zero_impr: 1000,          // more than N impressions ...
  zero_ctr: 0.8,            // ... and CTR below X %
  zero_spend: 4,            // more than $X spent
  zero_cpc: 0.8,            // avg CPC above $X ...
  zero_cpc_clicks: 3,       // ... with more than N clicks
  min_roas: 1.8,            // ROAS below X -> STOP
  close_roas: 1.5,          // ROAS between this and min_roas ...
  close_orders: 2,          // ... with at least N orders -> try bid cut
  ok_high_cpc: 0.8,         // OK product with CPC above X -> lower bid
  st_cost: 10,              // search term / keyword: 0 conv and cost above X -> negative candidate
  ngram_min_terms: 3,       // n-gram must appear in at least N search terms
  low_qs: 4,                // Quality Score at or below -> flag
  seg_min_share: 5,         // segment needs at least X % of spend to be judged
  is_budget_lost: 10,       // campaign losing more than X % impression share to budget
  min_monthly_conv: 15,     // below this, Smart Bidding can't be judged (per month)
  display_currency: 'EUR',
};

function getRules() {
  const row = db.prepare("SELECT value FROM settings WHERE key='rules'").get();
  return { ...DEFAULT_RULES, ...(row ? JSON.parse(row.value) : {}) };
}
function setRules(r) {
  const clean = {};
  for (const k of Object.keys(DEFAULT_RULES)) {
    if (r[k] === undefined) continue;
    clean[k] = k === 'display_currency' ? String(r[k]).toUpperCase() : Number(r[k]);
  }
  db.prepare("INSERT INTO settings(key,value) VALUES('rules',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value")
    .run(JSON.stringify({ ...getRules(), ...clean }));
  return getRules();
}

module.exports = { db, getRules, setRules, DEFAULT_RULES, DATA_DIR };
