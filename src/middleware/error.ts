import type { Context } from "hono";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import * as Sentry from "@sentry/cloudflare";

/**
 * Single error funnel. Never leaks stack traces or internal messages —
 * responses carry only a short, safe `error` string (anything thrown that is
 * not an HttpError becomes a generic 500).
 */
export function errorHandler(err: Error, c: Context) {
  console.error(`[error] ${c.req.method} ${c.req.path}: ${err.message}`);
  // Only server faults go to Sentry — HttpErrors are expected client-facing
  // 4xx outcomes (validation, auth, conflict), not incidents.
  if (!(err instanceof HttpError)) {
    Sentry.captureException(err, {
      tags: { method: c.req.method, path: c.req.path },
    });
  }
  if (err instanceof HttpError) {
    return c.json({ error: err.publicMessage }, err.status as ContentfulStatusCode);
  }
  return c.json({ error: "Internal server error" }, 500);
}

/** 404 for unknown routes — including any would-be signup endpoint. */
export function notFoundHandler(c: Context) {
  return c.json({ error: "Not found" }, 404);
}

export class HttpError extends Error {
  constructor(
    public status: number,
    public publicMessage: string,
  ) {
    super(publicMessage);
    this.name = "HttpError";
  }
}

export class ValidationError extends HttpError {
  constructor(message = "Validation failed") {
    super(400, message);
    this.name = "ValidationError";
  }
}

export class NotFoundError extends HttpError {
  constructor(message = "Not found") {
    super(404, message);
    this.name = "NotFoundError";
  }
}

export class ConflictError extends HttpError {
  constructor(message = "Conflict") {
    super(409, message);
    this.name = "ConflictError";
  }
}

/** Reads a request JSON body, returning a plain record or `null` on invalid/non-object payloads. */
export async function readJsonBody(c: Context): Promise<Record<string, unknown> | null> {
  try {
    const raw: unknown = await c.req.json();
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
    return raw as Record<string, unknown>;
  } catch {
    return null;
  }
}

export class ForbiddenError extends HttpError {
  constructor(message = "Forbidden") {
    super(403, message);
    this.name = "ForbiddenError";
  }
}
