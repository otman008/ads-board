// Reuse the Shopify connections flowmail already has: read its `stores` table (read-only)
// and decrypt each store's offline access token with flowmail's ENCRYPTION_KEY.
const crypto = require('crypto');

let pool = null;
function getPool() {
  const url = process.env.FLOWMAIL_DATABASE_URL;
  if (!url) return null;
  if (!pool) {
    const { Pool } = require('pg');
    pool = new Pool({
      connectionString: url, max: 2,
      ssl: /railway\.internal|localhost|127\.0\.0\.1/.test(url) ? false : { rejectUnauthorized: false },
    });
  }
  return pool;
}
const enabled = () => !!(process.env.FLOWMAIL_DATABASE_URL && process.env.FLOWMAIL_ENCRYPTION_KEY);

function key() {
  const raw = (process.env.FLOWMAIL_ENCRYPTION_KEY || '').trim();
  const buf = /^[0-9a-fA-F]{64}$/.test(raw) ? Buffer.from(raw, 'hex') : Buffer.from(raw, 'base64');
  if (buf.length !== 32) throw new Error('FLOWMAIL_ENCRYPTION_KEY must decode to 32 bytes');
  return buf;
}
// flowmail format: base64(iv[12] | tag[16] | ciphertext)
function decryptFlowmail(blob) {
  const b = Buffer.from(blob, 'base64');
  const d = crypto.createDecipheriv('aes-256-gcm', key(), b.subarray(0, 12));
  d.setAuthTag(b.subarray(12, 28));
  return Buffer.concat([d.update(b.subarray(28)), d.final()]).toString('utf8');
}

async function listStores() {
  const p = getPool();
  if (!p) throw new Error('flowmail is not linked (FLOWMAIL_DATABASE_URL / FLOWMAIL_ENCRYPTION_KEY not set)');
  const { rows } = await p.query('select id, shop_domain, name, scopes, timezone, status from stores order by name');
  return rows.map(r => ({
    ...r,
    has_orders: /(^|,)\s*read_orders/.test(r.scopes || ''),
    has_products: /(^|,)\s*read_products/.test(r.scopes || ''),
    has_all_orders: /read_all_orders/.test(r.scopes || ''),
  }));
}

const cache = new Map(); // flowmail store id -> { token, at }
async function getToken(flowmailStoreId) {
  const c = cache.get(flowmailStoreId);
  if (c && Date.now() - c.at < 10 * 60_000) return c.token;
  const p = getPool();
  if (!p) throw new Error('flowmail is not linked');
  const { rows } = await p.query('select access_token, status from stores where id=$1', [flowmailStoreId]);
  if (!rows.length) throw new Error('Store no longer exists in flowmail');
  if (rows[0].status === 'uninstalled') throw new Error('flowmail app is uninstalled on this store');
  const token = decryptFlowmail(rows[0].access_token);
  cache.set(flowmailStoreId, { token, at: Date.now() });
  return token;
}
function forget(flowmailStoreId) { cache.delete(flowmailStoreId); }

module.exports = { enabled, listStores, getToken, forget };
