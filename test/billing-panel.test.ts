import { expect, it, vi } from "vitest";
import { env } from "cloudflare:test";
import { billingPanelView, formatBytesGb, normalizeBillingPanel } from "../src/app/billing-panel";
import { parseRateCardPayload } from "../src/app/components/billing";
import { getMessages } from "../src/app/i18n";
import { currentRateCard, sourceBillingPanel } from "../src/billing/quotes";
import { createCustomer, createSource } from "./billing-helpers";
import { api, ApiError, type BillingPanel, type QuoteRow } from "../src/app/api";

const quote = (version: number): QuoteRow => ({
  id: 1, sourceLinkId: 1, rateCardVersion: version, photoCount: 1, videoCount: 0,
  bytes: 7_000_000, amountIdr: 54, fixedFeeIdr: 0, itemsIdr: 12, bytesIdr: 42,
  status: "issued", createdAt: "2026-08-01 00:00:00", issuedAt: "2026-08-01 00:00:00", paidAt: null, itemBreakdown: null,
});

async function emptyPanel() {
  const id = await createSource(await createCustomer(), crypto.randomUUID());
  return await sourceBillingPanel(env.DB, id) as BillingPanel;
}

it("old-worker payloads preserve payment/quote access without inventing quotation state or current prices", async () => {
  const panel = await emptyPanel();
  const q = quote(panel.rateCard.version - 1);
  // These properties did not exist in the previous worker, even on issued rows.
  const legacyQuote = Object.fromEntries(Object.entries(q).filter(([key]) => key !== "itemBreakdown"));
  const payload = { ...panel, activeQuote: legacyQuote, latestIssuedQuote: legacyQuote, quotes: [legacyQuote] };
  Reflect.deleteProperty(payload, "quotation");
  Reflect.deleteProperty(payload, "pinnedRateCards");
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json(payload)));
  let normalized: BillingPanel;
  try {
    normalized = await api.billingPanel(panel.source.id);
  } finally {
    vi.unstubAllGlobals();
  }
  expect(normalized.quotation).toBeNull();
  expect(normalized.pinnedRateCards).toEqual([]);
  const view = billingPanelView(normalized);
  expect(view.payableQuote).toMatchObject({ id: q.id, amountIdr: 54, issuedAt: q.issuedAt, itemBreakdown: null });
  expect(view.visibleQuotes).toEqual([view.payableQuote]);
  expect(view.currentRateCard).toBeNull();
  expect(view.pinnedCards.get(q.rateCardVersion)).toBeUndefined();
});

it("a matching immutable version is safe for a legacy quote, but never a different current version", async () => {
  const panel = await emptyPanel();
  const q = quote(panel.rateCard.version);
  const view = billingPanelView(normalizeBillingPanel({ ...panel, activeQuote: q, quotes: [q], pinnedRateCards: [] }));
  expect(view.pinnedCards.get(q.rateCardVersion)).toEqual(panel.rateCard);
  expect(view.currentRateCard).toBeNull();
});

it("never-quoted sources expose the complete current card independently of quote renderers", async () => {
  const panel = await emptyPanel();
  const view = billingPanelView(normalizeBillingPanel(panel));
  expect(view.payableQuote).toBeNull();
  expect(view.visibleQuotes).toEqual([]);
  expect(view.currentRateCard).toEqual(panel.rateCard);
  expect(view.currentRateCard?.version).toBe((await currentRateCard(env.DB)).version);
  expect(view.currentRateCard).toHaveProperty("perGbIdr", 5_000);
  expect(view.currentRateCard).toHaveProperty("minOrderIdr", 10_000);
});

it("voided published history still uses only its pinned card, not a current-card basis", async () => {
  const panel = await emptyPanel();
  const q = { ...quote(panel.rateCard.version - 1), status: "void" as const };
  const view = billingPanelView(normalizeBillingPanel({ ...panel, quotes: [q], pinnedRateCards: [] }));
  expect(view.visibleQuotes).toEqual([q]);
  expect(view.currentRateCard).toBeNull();
  expect(view.pinnedCards.get(q.rateCardVersion)).toBeUndefined();
});

it.each([
  [7_000_000, "0.007 GB"], [1, "0.000000001 GB"], [999_999_999, "0.999999999 GB"],
  [0, "0 GB"], [1_900_000_000, "1.9 GB"], [1_000_000_000, "1 GB"],
  [100_007_000_000, "100.007 GB"], [Number.MAX_SAFE_INTEGER, "9007199.254740991 GB"],
])("frozen %s-byte quantities display precisely as %s", (bytes, display) => {
  expect(formatBytesGb(bytes as number)).toBe(display);
});

it("surfaces message from 400 inspection rejections instead of generic Request failed (400)", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn().mockResolvedValue(
      Response.json(
        { outcome: "rejected", message: "Nothing to continue — use Inspect to start a pass" },
        { status: 400 },
      ),
    ),
  );
  try {
    await expect(api.continueInspection(25)).rejects.toThrowError(
      new ApiError(400, "Nothing to continue — use Inspect to start a pass"),
    );
  } finally {
    vi.unstubAllGlobals();
  }
});

it("parseRateCardPayload returns specific field validation errors instead of throwing generic Error", () => {
  const rc = getMessages("en").admin.billing.rateCard;
  expect(
    parseRateCardPayload(
      {
        perGb: "5000",
        minOrder: "10000",
      },
      rc,
    ),
  ).toEqual({
    ok: true,
    payload: {
      per_gb_idr: 5_000,
      min_order_idr: 10_000,
    },
  });

  for (const bad of ["", "   ", "1.500", "1,500", "12.5", "-1", "abc"]) {
    expect(
      parseRateCardPayload(
        {
          perGb: bad,
          minOrder: "10000",
        },
        rc,
      ),
    ).toEqual({
      ok: false,
      error: rc.nonNegativeIntError(rc.fieldPerGbName),
    });
  }

  expect(
    parseRateCardPayload(
      {
        perGb: "5000",
        minOrder: "-1",
      },
      rc,
    ),
  ).toEqual({
    ok: false,
    error: rc.nonNegativeIntError(rc.fieldMinOrderName),
  });
});
