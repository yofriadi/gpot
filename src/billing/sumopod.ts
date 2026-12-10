/**
 * SumoPod Managed Payment gateway client and webhook verification.
 *
 * API docs (from SumoPod Managed Payment Quick Start):
 *   - Create payment: POST <baseUrl>/api/v1/payments
 *       Headers: Content-Type: application/json, X-Api-Key: <apiKey>
 *       Sandbox: https://api-pay-sandbox.sumopod.com
 *       Live:    https://api-pay.sumopod.com
 *   - Webhook verification:
 *       1) Svix HMAC-SHA256 (`svix-id`, `svix-timestamp`, `svix-signature`,
 *          secret `whsec_<base64>`), signed content `${id}.${timestamp}.${rawBody}`
 *       2) Optional direct token (`X-Webhook-Token` === `whtok_...`)
 *
 * Uses Web Crypto API so everything runs natively on Cloudflare Workers with
 * zero Node-only crypto dependencies.
 */

import type { Env } from "../types";

export const DEFAULT_SUMOPOD_BASE_URL = "https://api-pay.sumopod.com";
/** Default payment method code when SUMOPOD_PAY_METHOD is unset (SumoPod
 *  requires an explicit code whenever multiple methods like `qris` and
 *  `QRIS_INSTANT` are active on the merchant account). */
export const DEFAULT_SUMOPOD_PAY_METHOD = "qris";
const SUMOPOD_TIMEOUT_MS = 10_000;
/** Standard Svix replay window (±5 minutes). */
export const WEBHOOK_TIMESTAMP_TOLERANCE_SECONDS = 300;

export class SumoPodError extends Error {
  constructor(
    public readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = "SumoPodError";
  }
}

export interface CreateSumoPodPaymentInput {
  orderId: string;
  amountIdr: number;
  expiresInHours?: number;
  successReturnUrl?: string;
  cancelReturnUrl?: string;
  paymentMethodTypeCode?: string;
}

export interface SumoPodPaymentResponse {
  paymentId: string;
  orderId: string;
  amountIdr: number;
  feeIdr: number | null;
  netAmountIdr: number | null;
  paymentLinkUrl: string;
  status: string;
  expiresAt: string;
}

export type SumoPodEventType =
  | "payment.completed"
  | "payment.failed"
  | "payment.expired"
  | "payment.test";

export interface SumoPodWebhookData {
  paymentId: string;
  orderId: string;
  amountIdr: number | null;
  feeIdr: number | null;
  netAmountIdr: number | null;
  status: string | null;
  paymentMethod: string | null;
  paidAt: string | null;
  settledAt: string | null;
  completedAt: string | null;
}

export type SumoPodWebhookEvent =
  | { eventType: "payment.test"; data: Partial<SumoPodWebhookData> | null }
  | {
      eventType: "payment.completed";
      data: SumoPodWebhookData & { amountIdr: number };
    }
  | {
      eventType: "payment.failed" | "payment.expired";
      data: SumoPodWebhookData;
    };

// ---------------------------------------------------------------------------
// Config helpers
// ---------------------------------------------------------------------------

/** Validates and normalizes the SumoPod API base URL (HTTPS only). */
export function resolveSumoPodBaseUrl(env: Pick<Env, "SUMOPOD_PAY_API_BASE_URL">): string | null {
  const raw = env.SUMOPOD_PAY_API_BASE_URL?.trim() || DEFAULT_SUMOPOD_BASE_URL;
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    return null;
  }
  if (parsed.protocol !== "https:") return null;
  if (parsed.search || parsed.hash || parsed.username || parsed.password) return null;
  return `${parsed.origin}${parsed.pathname.replace(/\/+$/, "")}`;
}

export function sumopodCheckoutConfigured(
  env: Pick<Env, "SUMOPOD_PAY_API_KEY" | "SUMOPOD_PAY_API_BASE_URL">,
): boolean {
  return Boolean(env.SUMOPOD_PAY_API_KEY?.trim() && resolveSumoPodBaseUrl(env));
}

export function sumopodWebhookConfigured(
  env: Pick<Env, "SUMOPOD_WEBHOOK_SECRET" | "SUMOPOD_WEBHOOK_TOKEN">,
): boolean {
  return Boolean(env.SUMOPOD_WEBHOOK_SECRET?.trim() || env.SUMOPOD_WEBHOOK_TOKEN?.trim());
}

// ---------------------------------------------------------------------------
// Create Payment API
// ---------------------------------------------------------------------------

function parseOptionalInt(value: unknown): number | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) return null;
  return value;
}

function isHttpsUrl(value: unknown): value is string {
  if (typeof value !== "string" || value.length === 0) return false;
  try {
    return new URL(value).protocol === "https:";
  } catch {
    return false;
  }
}

export async function createSumoPodPayment(
  env: Pick<Env, "SUMOPOD_PAY_API_KEY" | "SUMOPOD_PAY_API_BASE_URL">,
  input: CreateSumoPodPaymentInput,
  fetchFn: typeof fetch = fetch,
): Promise<SumoPodPaymentResponse> {
  const apiKey = env.SUMOPOD_PAY_API_KEY?.trim();
  const baseUrl = resolveSumoPodBaseUrl(env);
  if (!apiKey || !baseUrl) {
    throw new SumoPodError(503, "Online payment is not configured");
  }
  if (!Number.isSafeInteger(input.amountIdr) || input.amountIdr <= 0) {
    throw new SumoPodError(400, "Payment amount must be a positive integer");
  }

  const expiresInHours = Math.min(24, Math.max(1, Math.trunc(input.expiresInHours ?? 24)));
  const body: Record<string, unknown> = {
    order_id: input.orderId,
    amount: input.amountIdr,
    currency: "IDR",
    expires_in_hours: expiresInHours,
  };
  if (input.successReturnUrl) body.success_return_url = input.successReturnUrl;
  if (input.cancelReturnUrl) body.cancel_return_url = input.cancelReturnUrl;
  if (input.paymentMethodTypeCode?.trim()) {
    body.payment_method_type_code = input.paymentMethodTypeCode.trim();
  }

  let res: Response;
  try {
    res = await fetchFn(`${baseUrl}/api/v1/payments`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Api-Key": apiKey,
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(SUMOPOD_TIMEOUT_MS),
    });
  } catch {
    throw new SumoPodError(502, "Could not reach payment gateway — please try again");
  }

  let parsed: Record<string, unknown> | null = null;
  try {
    const json = (await res.json()) as unknown;
    if (json && typeof json === "object" && !Array.isArray(json)) {
      parsed = json as Record<string, unknown>;
    }
  } catch {
    parsed = null;
  }

  if (!res.ok) {
    const upstreamMsg =
      (typeof parsed?.error === "string" && parsed.error) ||
      (typeof parsed?.message === "string" && parsed.message) ||
      `HTTP ${res.status}`;
    throw new SumoPodError(502, `Payment gateway error: ${upstreamMsg}`);
  }

  if (!parsed) {
    throw new SumoPodError(502, "Payment gateway returned an invalid response");
  }

  const paymentId = typeof parsed.payment_id === "string" ? parsed.payment_id.trim() : "";
  const orderId = typeof parsed.order_id === "string" ? parsed.order_id.trim() : "";
  const amount = parseOptionalInt(parsed.amount);
  const paymentLinkUrl = parsed.payment_link_url;
  const status = typeof parsed.status === "string" ? parsed.status.trim() : "pending";
  const expiresAt = typeof parsed.expires_at === "string" ? parsed.expires_at.trim() : "";

  if (
    !paymentId ||
    !orderId ||
    amount === null ||
    !isHttpsUrl(paymentLinkUrl) ||
    !expiresAt ||
    Number.isNaN(Date.parse(expiresAt))
  ) {
    throw new SumoPodError(502, "Payment gateway returned an incomplete payment response");
  }

  return {
    paymentId,
    orderId,
    amountIdr: amount,
    feeIdr: parseOptionalInt(parsed.fee),
    netAmountIdr: parseOptionalInt(parsed.net_amount),
    paymentLinkUrl,
    status,
    expiresAt,
  };
}

// ---------------------------------------------------------------------------
// Webhook verification (Web Crypto API — Svix HMAC-SHA256 + X-Webhook-Token)
// ---------------------------------------------------------------------------

function base64ToBytes(b64: string): Uint8Array<ArrayBuffer> | null {
  try {
    const binary = atob(b64);
    const bytes = new Uint8Array(new ArrayBuffer(binary.length));
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    return bytes;
  } catch {
    return null;
  }
}

export function timingSafeEqualBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a[i] ^ b[i];
  }
  return diff === 0;
}

/**
 * Verifies a Svix webhook signature (`svix-id`, `svix-timestamp`,
 * `svix-signature`) against the raw request body using HMAC-SHA256.
 * Enforces the ±5 minute replay window and supports rotated multi-signature
 * headers (`v1,<sig1> v1,<sig2>`).
 */
export async function verifySumoPodWebhookSignature(
  secret: string,
  svixId: string | null | undefined,
  svixTimestamp: string | null | undefined,
  svixSignature: string | null | undefined,
  rawBody: string,
  nowMs: number = Date.now(),
): Promise<boolean> {
  const trimmedSecret = secret.trim();
  if (!trimmedSecret || !svixId || !svixTimestamp || !svixSignature) return false;
  if (!/^\d+$/.test(svixTimestamp)) return false;

  const tsSeconds = Number(svixTimestamp);
  const nowSeconds = Math.floor(nowMs / 1000);
  if (!Number.isSafeInteger(tsSeconds)) return false;
  if (Math.abs(nowSeconds - tsSeconds) > WEBHOOK_TIMESTAMP_TOLERANCE_SECONDS) {
    return false;
  }

  const secretBase64 = trimmedSecret.startsWith("whsec_")
    ? trimmedSecret.slice("whsec_".length)
    : trimmedSecret;
  const secretBytes = base64ToBytes(secretBase64);
  if (!secretBytes || secretBytes.length === 0) return false;

  const key = await crypto.subtle.importKey(
    "raw",
    secretBytes,
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const signedContent = `${svixId}.${svixTimestamp}.${rawBody}`;
  const expectedMac = new Uint8Array(
    await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(signedContent)),
  );

  // `svix-signature` may contain multiple space-separated "v1,<base64>" entries
  // (during ~24h secret rotation windows). Check all valid v1 entries.
  let matched = false;
  for (const part of svixSignature.trim().split(/\s+/)) {
    const comma = part.indexOf(",");
    if (comma <= 0) continue;
    const version = part.slice(0, comma);
    const sigB64 = part.slice(comma + 1);
    if (version !== "v1" || !sigB64) continue;
    const candidate = base64ToBytes(sigB64);
    if (candidate && timingSafeEqualBytes(expectedMac, candidate)) {
      matched = true;
    }
  }
  return matched;
}

export function verifySumoPodWebhookToken(
  expectedToken: string,
  receivedToken: string | null | undefined,
): boolean {
  const expected = expectedToken.trim();
  if (!expected || !receivedToken) return false;
  const enc = new TextEncoder();
  return timingSafeEqualBytes(enc.encode(expected), enc.encode(receivedToken));
}

export type WebhookAuthResult =
  | { ok: true }
  | { ok: false; status: 503; reason: "unconfigured" }
  | { ok: false; status: 401; reason: "invalid_signature" | "invalid_token" };

/**
 * Verifies an incoming SumoPod webhook request. Fails closed when neither
 * `SUMOPOD_WEBHOOK_SECRET` nor `SUMOPOD_WEBHOOK_TOKEN` is configured. When both
 * are configured, both must verify.
 */
export async function verifySumoPodWebhookRequest(
  env: Pick<Env, "SUMOPOD_WEBHOOK_SECRET" | "SUMOPOD_WEBHOOK_TOKEN">,
  headers: Headers,
  rawBody: string,
  nowMs: number = Date.now(),
): Promise<WebhookAuthResult> {
  const secret = env.SUMOPOD_WEBHOOK_SECRET?.trim() || "";
  const token = env.SUMOPOD_WEBHOOK_TOKEN?.trim() || "";
  if (!secret && !token) {
    return { ok: false, status: 503, reason: "unconfigured" };
  }
  if (secret) {
    const valid = await verifySumoPodWebhookSignature(
      secret,
      headers.get("svix-id"),
      headers.get("svix-timestamp"),
      headers.get("svix-signature"),
      rawBody,
      nowMs,
    );
    if (!valid) return { ok: false, status: 401, reason: "invalid_signature" };
  }
  if (token) {
    const valid = verifySumoPodWebhookToken(token, headers.get("x-webhook-token"));
    if (!valid) return { ok: false, status: 401, reason: "invalid_token" };
  }
  return { ok: true };
}

// ---------------------------------------------------------------------------
// Webhook payload parser
// ---------------------------------------------------------------------------

function optString(value: unknown): string | null {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : null;
}

export function parseSumoPodWebhookPayload(raw: unknown): SumoPodWebhookEvent {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new SumoPodError(400, "Webhook body must be a JSON object");
  }
  const obj = raw as Record<string, unknown>;
  const eventType = obj.event_type;
  if (
    eventType !== "payment.completed" &&
    eventType !== "payment.failed" &&
    eventType !== "payment.expired" &&
    eventType !== "payment.test"
  ) {
    throw new SumoPodError(400, "Unsupported webhook event_type");
  }

  const rawData = obj.data;
  if (eventType === "payment.test") {
    if (!rawData || typeof rawData !== "object" || Array.isArray(rawData)) {
      return { eventType: "payment.test", data: null };
    }
    const d = rawData as Record<string, unknown>;
    return {
      eventType: "payment.test",
      data: {
        paymentId: optString(d.payment_id) ?? undefined,
        orderId: optString(d.order_id) ?? undefined,
      },
    };
  }

  if (!rawData || typeof rawData !== "object" || Array.isArray(rawData)) {
    throw new SumoPodError(400, "Webhook data object is required");
  }
  const d = rawData as Record<string, unknown>;
  const paymentId = optString(d.payment_id);
  const orderId = optString(d.order_id);
  if (!paymentId || !orderId) {
    throw new SumoPodError(400, "Webhook data requires payment_id and order_id");
  }

  const amountIdr = parseOptionalInt(d.amount);
  const parsedData: SumoPodWebhookData = {
    paymentId,
    orderId,
    amountIdr,
    feeIdr: parseOptionalInt(d.fee),
    netAmountIdr: parseOptionalInt(d.net_amount),
    status: optString(d.status),
    paymentMethod: optString(d.payment_method),
    paidAt: optString(d.paid_at),
    settledAt: optString(d.settled_at),
    completedAt: optString(d.completed_at),
  };

  if (eventType === "payment.completed") {
    if (amountIdr === null || amountIdr <= 0) {
      throw new SumoPodError(400, "payment.completed requires a positive integer amount");
    }
    return { eventType: "payment.completed", data: { ...parsedData, amountIdr } };
  }

  return { eventType, data: parsedData };
}
