// AI analysis grounded in the project's own rules (knowledge/*.md, editable in Settings).
const fs = require('fs');
const path = require('path');
const { db } = require('./db');

const read = f => { try { return fs.readFileSync(path.join(__dirname, '..', 'knowledge', f), 'utf8'); } catch { return ''; } };
const DEFAULT_INSTRUCTIONS = `${read('analyst.md')}\n\n# Store stop rules (project document)\n\n${read('stop-rules.md')}`;

function getInstructions() {
  const row = db.prepare("SELECT value FROM settings WHERE key='ai_instructions'").get();
  return row?.value || DEFAULT_INSTRUCTIONS;
}
function setInstructions(text) {
  if (!text.trim()) db.prepare("DELETE FROM settings WHERE key='ai_instructions'").run();
  else db.prepare("INSERT INTO settings(key,value) VALUES('ai_instructions',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").run(text);
}

function provider() {
  if (process.env.ANTHROPIC_API_KEY) return { name: 'anthropic', model: process.env.AI_MODEL || 'claude-sonnet-5-5' };
  if (process.env.OPENROUTER_API_KEY) return { name: 'openrouter', model: process.env.AI_MODEL || 'anthropic/claude-sonnet-4.5' };
  return null;
}
function status() {
  const p = provider();
  return p ? { enabled: true, provider: p.name, model: p.model } : { enabled: false };
}

async function generateReport(context, question) {
  const p = provider();
  if (!p) throw new Error('AI is not configured: set ANTHROPIC_API_KEY or OPENROUTER_API_KEY on the ads-board service.');
  const system = `${getInstructions()}\n\n# Output\nWrite the report in markdown following the report format. Use only numbers present in DATA; when a number is derived, show how. All money is in the currency given in DATA. Today is ${new Date().toISOString().slice(0, 10)}.`;
  let data = JSON.stringify(context);
  if (data.length > 150_000) data = data.slice(0, 150_000) + '…(truncated)';
  const user = `${question ? `Question from the account owner: ${question}\n\n` : ''}DATA (computed by Ads Board from Shopify + Google Ads exports; deterministic rule results included):\n${data}`;

  if (p.name === 'anthropic') {
    const res = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-api-key': process.env.ANTHROPIC_API_KEY, 'anthropic-version': '2023-06-01' },
      body: JSON.stringify({ model: p.model, max_tokens: 8000, system, messages: [{ role: 'user', content: user }] }),
    });
    const j = await res.json();
    if (!res.ok) throw new Error(`Anthropic API: ${j.error?.message || res.status}`);
    return { model: p.model, text: (j.content || []).filter(c => c.type === 'text').map(c => c.text).join('\n') };
  }
  const res = await fetch('https://openrouter.ai/api/v1/chat/completions', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${process.env.OPENROUTER_API_KEY}` },
    body: JSON.stringify({ model: p.model, temperature: 0.2, max_tokens: 8000, messages: [{ role: 'system', content: system }, { role: 'user', content: user }] }),
  });
  const j = await res.json();
  if (!res.ok) throw new Error(`OpenRouter: ${j.error?.message || res.status}`);
  return { model: p.model, text: j.choices?.[0]?.message?.content || '' };
}

module.exports = { generateReport, status, getInstructions, setInstructions, DEFAULT_INSTRUCTIONS };
