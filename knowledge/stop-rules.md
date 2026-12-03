# Google Ads Product Stop Rules

How we decide which Shopping / Performance Max products to **exclude from the campaign**, by matching Google Ads spend to Shopify revenue per product.

---

## 1. Inputs

| File | Where | Notes |
|---|---|---|
| **Google Ads product report** (CSV) | Google Ads → Products → Download | Line 2 = date range. Needs Item ID, Impr., Product clicks, Cost, Avg. CPC, Conversions, Conv. value |
| **Shopify "Total sales over time"** (CSV) | Shopify Analytics, grouped by **Product ID** | Needs Orders, Total sales, Sales reversals |

**Both files must cover the same dates and the same store.**

---

## 2. Revenue definition

> **Revenue = Total sales + refunds** (i.e. `Total sales − Sales reversals`)

- Refunds are **added back**, so this is real day-to-day revenue.
- Discounts stay deducted (they're already inside Total sales).
- A product whose order was later refunded still counts as **having sales**.

**ROAS = Shopify revenue ÷ Google Ads spend**

---

## 3. The rules

A product is judged by **one of two rule sets**, depending on whether it has sales.

### A. Zero-sales rules: product has **0 sales**

If **any one** of these is true → **STOP (exclude)**

| Rule | Condition |
|---|---|
| Many clicks | more than **30 clicks** and 0 sales |
| Low CTR | more than **1,000 impressions**, CTR below **0.8%**, and 0 sales |
| High spend | more than **$4 spent** and 0 sales |
| High CPC | average CPC above **$0.80**, more than **3 clicks**, and 0 sales |

### B. Revenue rule: product **has sales**

Once a product has revenue, clicks / CTR / CPC / spend are **no longer stop reasons**. It is judged on ROAS only.

| Rule | Condition |
|---|---|
| Low ROAS | ROAS below **1.8** → **STOP** |

---

## 4. Status labels

| Status | Meaning | Action |
|---|---|---|
| **STOP: 0 sales** | Broke a zero-sales rule | Exclude item ID |
| **STOP: Low ROAS** | Has sales, ROAS < 1.8 | Exclude item ID (or cut bid if close to 1.8 with steady orders) |
| **Testing** | 0 sales, but no limit reached yet | Leave running |
| **OK** | Has sales, ROAS ≥ 1.8 | Keep; scale strong ones |
| **No spend** | Cost = 0 | Ignore |

**Never stop a product with ROAS ≥ 1.8.** If it has a high CPC, lower the bid instead.

---

## 5. Checks before every run

1. **Same store?** Shopify Product IDs must appear inside the Google Item IDs (`shopify_<country>_<productId>_<variantId>`). If almost none match, the files are from different stores. Stop and get the right export.
2. **Same dates?** Compare the ads report date range (line 2) with the Shopify filename.
   - Shopify period **shorter** than ads → list is **too harsh**. Only exclude products Google also shows with 0 conversions (or Google ROAS < 1.8) for the full period; hold the rest.
   - Shopify period **longer** than ads → list is **too lenient**. STOPs are safe; check OK products whose Google ROAS < 1.8.
   - Ads report set to **"All time"** → re-export with matching dates.
3. **Same currency?** Ad spend is in USD. Compare Google conv. value ÷ Shopify revenue on 1-order/1-conversion products:
   - ≈ 1.00 → same currency, no conversion.
   - Anything else (e.g. 1.107 EUR, 1.28 GBP) → convert Shopify revenue to USD at that rate.
4. **SKU-based feeds:** if Item IDs are SKUs (not `shopify_…`), the Product ID export can't be matched. Use a Shopify export grouped by **Product variant SKU**.
5. **Multi-market feeds:** the same item ID can appear once per market (US, CA, UK, EU, AU, NZ). Add the markets up per product, and list each item ID once. Excluding an item ID excludes it in all markets.
6. **Unattributed rows:** Shopify rows with no Product ID (shipping, deleted products, refunds) are left out and noted.

---

## 6. Output

Excel file `<Store>_stop_rules.xlsx`:

- **STOP list:** STOP products, sorted by spend, with reasons
- **Item IDs to exclude:** one Google Ads item ID per row, ready to paste into the campaign exclusion
- **Rules:** editable thresholds, periods, currency/FX rate
- **All products:** every product with spend, with flags and status

Summary also flags:
- STOP products where **Google shows a sale but Shopify doesn't** (check before excluding: usually credited to a sister listing)
- Products **still spending after a previous exclusion** (exclusion not applied)
- **OK products with high CPC** → lower bid
- Low ROAS products **close to 1.8 with steady orders** → bid cut may rescue them

---

## 7. Stores seen so far

| Store | Item ID country | Shopify currency | Notes |
|---|---|---|---|
| UK | `gb` | USD | |
| Denmark | `dk` | USD | |
| Germany: Selmira | `de` | EUR (≈1.14) | |
| Germany: Rebolet | `de` | USD | |
| Germany 3 | `de` | USD | |
| Germany 4 | `de` | EUR (≈1.107) | |
| Germany: SKU feed | SKUs | EUR | Needs Shopify export by variant SKU |
| US watches | `us` | USD | 5 markets; UK market losing money |
| US 2 (toys) | `us` | non-USD (≈1.27–1.28) | |
| US 3 (beauty/gifts) | `us` | USD | |
| US Home & Garden | `us` | USD | 5 markets; Google shows 0 conversions, so check tracking |
