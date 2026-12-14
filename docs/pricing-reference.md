# Pricing Reference — Single Flat Per-GB Model

Reference for the single flat per-GB pricing model (seeded as rate card v1 in `migrations/0000_init.sql` and synced with `PUBLISHED_RATE_CARD` in `src/billing/published-card.ts`). The engine lives in `src/billing/pricing.ts` (pure, exact-integer); the Google One tier constants live in `src/billing/google-cost.ts`.

Every price knob below is **rate-card data** — admin-editable from the dashboard (Admin → Rate card). Adjusting any of them creates a new card version; quotes pin the version they were priced with; previous versions stay read-only. **A price change is never a code change.**

---

## 1. Pricing formula

A quote's amount is one exact integer calculation over all billable media bytes (photos + videos combined):

```text
total_bytes    = sum(photo bytes) + sum(video bytes)
bytes_idr      = ceil(per_gb_idr × total_bytes / 10⁹)
items_idr      = 0
fixed_fee_idr  = 0
amount_idr     = bytes_idr
```

- **No per-file handling fees, no photo/video rate split, no megapixel tiers, no video duration fees, no storage brackets.**
- **Decimal units throughout:** `1 GB = 10⁹ bytes`, `1 TB = 10¹² bytes`, matching Google One's advertised capacities.
- **Exact BigInt arithmetic:** One final `ceil` over the exact billable byte sum so there is zero floating-point drift and at most 1 IDR rounding per quote.

---

## 2. Rate card knobs (v1 seeded defaults)

| Knob (column)   | v1 default    | Notes                                                                   |
| --------------- | ------------- | ----------------------------------------------------------------------- |
| `per_gb_idr`    | **Rp 5.000**  | Flat rate per decimal GB of billable photos and videos                  |
| `min_order_idr` | **Rp 10.000** | Minimum payment amount for online checkout (**0 disables the minimum**) |

---

## 3. Minimum order enforcement

- Quotes are always issued at their **true calculated amount** (`amount_idr = bytes_idr`) so the breakdown matches the exact media in the folder.
- When `min_order_idr > 0` and `0 < amount_idr < min_order_idr`:
  - The album remains in `awaiting_payment` and `GET /api/me/sources` returns `canPay: true`, `belowMinOrder: true`, and `minOrderIdr`.
  - The customer album detail page keeps the **Pay** CTA button enabled and displays a note below it stating that the minimum payment (`min_order_idr`) applies.
  - `POST /api/me/sources/:id/pay` initiates checkout for `min_order_idr` (`effectivePaymentAmountIdr`), and webhook settlement verifies that effective payable amount against the quote's pinned rate card.
- When the customer adds more files to their Google Drive folder, inspection marks the existing quote `stale` (showing **Updating quote…**) and automatically issues an updated quote.

---

## 4. Worked examples (v1 defaults)

| Library                                    | Total size | Calculated quote | Payable amount |
| ------------------------------------------ | ---------- | ---------------- | -------------- |
| 0.5 GB short FHD video (1 clip)            | 0.5 GB     | Rp 2.500         | **Rp 10.000** *(minimum)* |
| 0.5 GB phone photos (~140 × 3.57 MB)       | 0.5 GB     | Rp 2.500         | **Rp 10.000** *(minimum)* |
| 2 GB mixed album                           | 2 GB       | Rp 10.000        | **Rp 10.000**  |
| 1,000 × 10 MB wedding photos               | 10 GB      | Rp 50.000        | **Rp 50.000**  |
| 3,000 × 10 MB wedding photos               | 30 GB      | Rp 150.000       | **Rp 150.000** |
| 10 GB photos + 10 GB video                 | 20 GB      | Rp 100.000       | **Rp 100.000** |

---

## 5. Frozen breakdown & pinned versions

- Every issued quote freezes `item_breakdown_json` (`v: 4`) containing the pinned `rateCard`, `photoCount`, `videoCount`, `photoBytes`, `videoBytes`, `totalBytes`, and `bytesIdr`.
- `photoBytes + videoBytes === totalBytes` and `bytesIdr === amount_idr`.
- Quotes always render and validate `min_order_idr` against their **own pinned `rate_card_version`**, never substituting a later card version.

---

## 6. Google One tier reference (display-only)

Shown next to quotes in the admin billing panel (`src/billing/google-cost.ts`, never part of the charged amount):

| Tier    | Capacity | Monthly (IDR) |
| ------- | -------- | ------------- |
| Free    | 15 GB    | 0             |
| Basic   | 30 GB    | 14.500        |
| Lite    | 100 GB   | 32.000        |
| AI Plus | 400 GB   | 75.000        |
| —       | 2 TB     | 158.000       |
| AI Pro  | 5 TB     | 309.000       |
