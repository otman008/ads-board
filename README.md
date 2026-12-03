# Ads Board

Multi-store Shopify revenue dashboard + Google Ads product stop rules.

- **Live Shopify sync** (every 2 hours) for every connected store: daily total sales, orders, shipping, discounts, taxes, refunds by refund date, revenue and refunds by product.
- **EUR / USD** view with daily ECB exchange rates (Frankfurter API).
- **Google Ads CSV uploads**: product reports (stop rules, spend by product) and day-segmented reports (daily spend, last 7 days, campaigns, spend spikes).
- **Stop rules** from `google-ads-stop-rules.md`: zero-sales rules (clicks / CTR / spend / CPC), ROAS < 1.8, the pre-run checks (same store, same dates, same currency, SKU feeds, multi-market), flags, and `<Store>_stop_rules.xlsx` export.
- **Advisory signals** adapted from the referenced analyzer skills: P(0) statistical evidence for zero-sales stops, break-even ROAS tiers (Star / Core / Drain / Dead), Google vs Shopify tracking divergence, spend anomaly detection.

## Environment variables

| Variable | Required | Notes |
|---|---|---|
| `APP_PASSWORD` | yes | Login password |
| `APP_SECRET` | yes | Long random string; encrypts store credentials and signs sessions. Don't change it later (stored credentials become unreadable). |
| `DATA_DIR` | on Railway | Mount a volume (e.g. `/data`) and set `DATA_DIR=/data` |
| `SHOPIFY_API_VERSION` | no | Default `2026-04` |
| `SYNC_CRON` | no | Default `7 */2 * * *` (UTC) |
| `FLOWMAIL_DATABASE_URL` | no | flowmail Postgres URL; enables "Import from flowmail" |
| `FLOWMAIL_ENCRYPTION_KEY` | no | flowmail ENCRYPTION_KEY, to read its stored Shopify tokens |
| `ANTHROPIC_API_KEY` or `OPENROUTER_API_KEY` | no | Enables AI reports |
| `AI_MODEL` | no | Default `claude-sonnet-5-5` (Anthropic) or `anthropic/claude-sonnet-4.5` (OpenRouter) |

## Reports

Products, Campaigns (day/week/month), Search terms, Keywords, Device, Location, Day of week, Hour. See the in-app Report guide.

## Connecting a store

Dev Dashboard app (dev.shopify.com) → create app → scopes `read_orders`, `read_products` (+ `read_all_orders` for history over 60 days) → release → install on the store → paste client ID + secret. Old admin-created custom apps can use their `shpat_` token instead.

## Run locally

```
npm install
APP_PASSWORD=... APP_SECRET=... npm start
```
