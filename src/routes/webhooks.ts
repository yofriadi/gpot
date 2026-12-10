/**
 * Server-to-server payment webhooks (SumoPod Managed Payment).
 *
 * Mounted before browser CSRF `originValidation()` in `src/index.ts`; every
 * request is authenticated cryptographically via Svix HMAC-SHA256 signature
 * (`SUMOPOD_WEBHOOK_SECRET`) and/or `X-Webhook-Token` (`SUMOPOD_WEBHOOK_TOKEN`),
 * failing closed when neither is configured.
 */

import { Hono } from "hono";
import { handleSumoPodWebhookEvent } from "../billing/payments";
import { BillingError } from "../billing/quotes";
import {
  parseSumoPodWebhookPayload,
  SumoPodError,
  verifySumoPodWebhookRequest,
} from "../billing/sumopod";
import { HttpError } from "../middleware/error";
import type { Env, SessionUser } from "../types";

const webhookRoutes = new Hono<{ Bindings: Env; Variables: { user?: SessionUser } }>();

webhookRoutes.post("/sumopod", async (c) => {
  const rawBody = await c.req.text();
  const auth = await verifySumoPodWebhookRequest(c.env, c.req.raw.headers, rawBody, Date.now());
  if (!auth.ok) {
    const message =
      auth.reason === "unconfigured"
        ? "SumoPod webhook verification is not configured"
        : auth.reason === "invalid_signature"
          ? "Invalid webhook signature"
          : "Invalid webhook token";
    return c.json({ error: message }, auth.status);
  }

  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(rawBody);
  } catch {
    return c.json({ error: "Invalid JSON payload" }, 400);
  }

  try {
    const event = parseSumoPodWebhookPayload(parsedJson);
    const result = await handleSumoPodWebhookEvent(c.env.DB, event, Date.now());
    return c.json(result, 200);
  } catch (err) {
    if (err instanceof SumoPodError || err instanceof BillingError) {
      throw new HttpError(err.status, err.message);
    }
    throw err;
  }
});

export default webhookRoutes;
