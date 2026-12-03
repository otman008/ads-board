// AES-256-GCM encryption for store credentials, plus signed session cookies.
const crypto = require('crypto');

const SECRET = process.env.APP_SECRET || '';
if (!SECRET || SECRET.length < 16) {
  console.warn('[security] APP_SECRET is missing or short. Set a long random APP_SECRET.');
}
const KEY = crypto.createHash('sha256').update(SECRET || 'dev-only-secret').digest();

function encrypt(text) {
  if (text == null || text === '') return null;
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', KEY, iv);
  const enc = Buffer.concat([c.update(String(text), 'utf8'), c.final()]);
  return [iv, c.getAuthTag(), enc].map(b => b.toString('base64')).join('.');
}
function decrypt(blob) {
  if (!blob) return null;
  const [iv, tag, enc] = blob.split('.').map(s => Buffer.from(s, 'base64'));
  const d = crypto.createDecipheriv('aes-256-gcm', KEY, iv);
  d.setAuthTag(tag);
  return Buffer.concat([d.update(enc), d.final()]).toString('utf8');
}

function sign(value) {
  const mac = crypto.createHmac('sha256', KEY).update(value).digest('base64url');
  return `${value}.${mac}`;
}
function verify(signed) {
  if (!signed) return null;
  const i = signed.lastIndexOf('.');
  if (i < 0) return null;
  const value = signed.slice(0, i);
  const expected = sign(value);
  const a = Buffer.from(expected), b = Buffer.from(signed);
  return a.length === b.length && crypto.timingSafeEqual(a, b) ? value : null;
}
function safeEqual(a, b) {
  const ha = crypto.createHash('sha256').update(String(a)).digest();
  const hb = crypto.createHash('sha256').update(String(b)).digest();
  return crypto.timingSafeEqual(ha, hb);
}

module.exports = { encrypt, decrypt, sign, verify, safeEqual };
