/**
 * Unit tests for the login-code core (openspec add-email-code-login task 2.4):
 * throttle math (60s / 5-per-hour / 10-per-day windows), attempt-cap racing,
 * expiry, replacement invalidation, and the request PK race.
 *
 * Pure functions are tested directly; the atomic SQL paths run against the
 * real test D1 (shared with the SELF worker — design D7). Time is passed
 * explicitly (the `now` parameter) so no fake timers are needed.
 */

import { beforeEach, describe, expect, it } from "vitest";
import { env } from "cloudflare:test";
import {
  CODE_TTL_MS,
  DAILY_LIMIT,
  DAILY_MS,
  MAX_ATTEMPTS,
  RESEND_COOLDOWN_MS,
  WINDOW_LIMIT,
  WINDOW_MS,
  requestCode,
  verifyCode,
  throttleDecision,
} from "../src/login-codes";
import type { ThrottleRow } from "../src/login-codes";

const T0 = 1_800_000_000_000; // a fixed epoch ms baseline
const EMAIL = "lc-test@gpot.test";

async function rowCount(email = EMAIL) {
  const r = await env.DB.prepare("SELECT COUNT(*) AS n FROM login_codes WHERE email = ?")
    .bind(email)
    .first<{ n: number }>();
  return r!.n;
}

beforeEach(async () => {
  await env.DB.prepare("DELETE FROM login_codes WHERE email = ?").bind(EMAIL).run();
});

describe("throttle math (pure)", () => {
  const base = (): ThrottleRow => ({
    sentAt: T0,
    windowStartedAt: T0,
    windowCount: 1,
    dailyStartedAt: T0,
    dailyCount: 1,
  });

  it("throttles a request inside the 60s resend cooldown", () => {
    expect(throttleDecision(base(), T0 + 59_000)).toEqual({
      throttled: true,
      reason: "cooldown",
    });
  });

  it("allows the first request past the cooldown", () => {
    const d = throttleDecision(base(), T0 + RESEND_COOLDOWN_MS);
    expect(d.throttled).toBe(false);
  });

  it("throttles beyond 5 codes in a rolling hour", () => {
    const row = { ...base(), windowCount: WINDOW_LIMIT };
    const d = throttleDecision(row, T0 + RESEND_COOLDOWN_MS);
    expect(d).toEqual({ throttled: true, reason: "window" });
  });

  it("resets the hourly window once the hour rolls", () => {
    const row = { ...base(), windowCount: WINDOW_LIMIT };
    const d = throttleDecision(row, T0 + WINDOW_MS);
    expect(d.throttled).toBe(false);
    if (!d.throttled) expect(d.windowCount).toBe(1); // window reopened
  });

  it("throttles beyond 10 codes in a rolling day (hourly windows may still be open)", () => {
    const row = { ...base(), dailyCount: DAILY_LIMIT };
    const d = throttleDecision(row, T0 + RESEND_COOLDOWN_MS);
    expect(d).toEqual({ throttled: true, reason: "daily" });
  });

  it("resets the daily window once the day rolls", () => {
    const row = { ...base(), dailyCount: DAILY_LIMIT };
    const d = throttleDecision(row, T0 + DAILY_MS);
    expect(d.throttled).toBe(false);
    if (!d.throttled) expect(d.dailyCount).toBe(1); // day window reopened
  });

  it("counts a fifth code inside the hour but blocks the sixth", () => {
    // 4 previous sends inside the current window.
    const row = { ...base(), windowCount: 4, dailyCount: 5 };
    const fifth = throttleDecision(row, T0 + RESEND_COOLDOWN_MS);
    expect(fifth.throttled).toBe(false);
    if (!fifth.throttled) expect(fifth.windowCount).toBe(5);

    const sixth = throttleDecision({ ...row, windowCount: 5 }, T0 + RESEND_COOLDOWN_MS);
    expect(sixth).toEqual({ throttled: true, reason: "window" });
  });
});

describe("requestCode (atomic insert-or-replace)", () => {
  it("stores a hashed code and returns the plaintext to the caller only", async () => {
    const r = await requestCode(env, EMAIL, T0);
    expect(r.sent).toBe(true);
    if (!r.sent) return;
    expect(r.code).toMatch(/^\d{6}$/);

    const row = await env.DB.prepare("SELECT * FROM login_codes WHERE email = ?")
      .bind(EMAIL)
      .first<{ code_hash: string; salt: string; attempts: number; expires_at: number }>();
    expect(row).toBeTruthy();
    expect(row!.code_hash).not.toContain(r.code);
    expect(row!.attempts).toBe(0);
    expect(row!.expires_at).toBe(T0 + CODE_TTL_MS);
  });

  it("silently refuses a resend within 60s (no store change)", async () => {
    const first = await requestCode(env, EMAIL, T0);
    expect(first.sent).toBe(true);
    const row1 = await env.DB.prepare("SELECT code_hash, sent_at FROM login_codes WHERE email = ?")
      .bind(EMAIL)
      .first<{ code_hash: string; sent_at: number }>();

    const second = await requestCode(env, EMAIL, T0 + 30_000);
    expect(second.sent).toBe(false);

    const row2 = await env.DB.prepare("SELECT code_hash, sent_at FROM login_codes WHERE email = ?")
      .bind(EMAIL)
      .first<{ code_hash: string; sent_at: number }>();
    expect(row2!.code_hash).toBe(row1!.code_hash); // untouched
    expect(row2!.sent_at).toBe(row1!.sent_at);
  });

  it("enforces 5-per-hour in SQL, then allows again once the hour rolls", async () => {
    const times = [T0, T0 + 60_000, T0 + 120_000, T0 + 180_000, T0 + 240_000];
    for (const t of times) expect((await requestCode(env, EMAIL, t)).sent).toBe(true);

    // Sixth inside the hour: suppressed.
    expect((await requestCode(env, EMAIL, T0 + 300_000)).sent).toBe(false);

    // Past the rolling hour: allowed, and the window counter reopened at 1.
    expect((await requestCode(env, EMAIL, T0 + WINDOW_MS)).sent).toBe(true);
    const row = await env.DB.prepare(
      "SELECT window_started_at, window_count FROM login_codes WHERE email = ?",
    )
      .bind(EMAIL)
      .first<{ window_started_at: number; window_count: number }>();
    expect(row!.window_count).toBe(1);
    expect(row!.window_started_at).toBe(T0 + WINDOW_MS);
  });

  it("enforces 10-per-day even while hourly windows keep rolling", async () => {
    // 10 sends, each in a fresh rolling hour (hourly limit never trips).
    for (let i = 0; i < DAILY_LIMIT; i++) {
      const t = T0 + i * WINDOW_MS;
      const r = await requestCode(env, EMAIL, t);
      expect(r.sent, `send ${i + 1} at +${i}h`).toBe(true);
    }
    // 11th, a fresh hour later but inside the same rolling day: suppressed.
    const r11 = await requestCode(env, EMAIL, T0 + DAILY_LIMIT * WINDOW_MS);
    expect(r11.sent).toBe(false);
  });

  it("lets exactly one winner through a concurrent same-email request race", async () => {
    const results = await Promise.all(
      Array.from({ length: 8 }, (_, i) => requestCode(env, EMAIL, T0 + i)),
    );
    const winners = results.filter((r) => r.sent);
    expect(winners.length).toBe(1);
    // One row, one code stored.
    expect(await rowCount()).toBe(1);
  });
});

describe("verifyCode", () => {
  it("verifies the correct code and consumes it (single use)", async () => {
    const r = await requestCode(env, EMAIL, T0);
    if (!r.sent) throw new Error("seed request was throttled");
    expect(await verifyCode(env, EMAIL, r.code, T0 + 1000)).toBe(true);
    expect(await rowCount()).toBe(0); // deleted on success
    expect(await verifyCode(env, EMAIL, r.code, T0 + 2000)).toBe(false); // cannot verify twice
  });

  it("rejects a wrong code but leaves the budget intact for the correct one", async () => {
    const r = await requestCode(env, EMAIL, T0);
    if (!r.sent) throw new Error("seed request was throttled");

    expect(await verifyCode(env, EMAIL, "000000" === r.code ? "111111" : "000000", T0 + 1000)).toBe(
      false,
    );
    expect(await verifyCode(env, EMAIL, r.code, T0 + 2000)).toBe(true);
  });

  it("increments attempts atomically: the cap is hard under parallel wrong codes", async () => {
    const r = await requestCode(env, EMAIL, T0);
    if (!r.sent) throw new Error("seed request was throttled");

    // MAX_ATTEMPTS parallel WRONG verifications: all fail (wrong code),
    // and the atomic guard means at most 5 increments ever land.
    const wrong = r.code === "000000" ? "999999" : "000000";
    const verdicts = await Promise.all(
      Array.from({ length: MAX_ATTEMPTS }, () => verifyCode(env, EMAIL, wrong, T0 + 1000)),
    );
    expect(verdicts.every((v) => v === false)).toBe(true);

    const row = await env.DB.prepare("SELECT attempts FROM login_codes WHERE email = ?")
      .bind(EMAIL)
      .first<{ attempts: number }>();
    expect(row!.attempts).toBe(MAX_ATTEMPTS); // capped, never raced past

    // Budget exhausted: the correct code no longer verifies.
    expect(await verifyCode(env, EMAIL, r.code, T0 + 2000)).toBe(false);
  });

  it("expires codes after the 10-minute TTL", async () => {
    const r = await requestCode(env, EMAIL, T0);
    if (!r.sent) throw new Error("seed request was throttled");

    // Exactly at/before the boundary: still valid.
    expect(await verifyCode(env, EMAIL, r.code, T0 + CODE_TTL_MS - 1)).toBe(true);

    // A fresh code, verified one tick past its expiry: rejected.
    const r2 = await requestCode(env, EMAIL, T0 + RESEND_COOLDOWN_MS);
    if (!r2.sent) throw new Error("second request was throttled");
    expect(await verifyCode(env, EMAIL, r2.code, T0 + RESEND_COOLDOWN_MS + CODE_TTL_MS + 1)).toBe(
      false,
    );
  });

  it("returns false for an unknown email without touching anything", async () => {
    expect(await verifyCode(env, "nobody@gpot.test", "123456", T0)).toBe(false);
  });
});

describe("replacement invalidation", () => {
  it("a new request atomically replaces the prior code, which stops verifying", async () => {
    const first = await requestCode(env, EMAIL, T0);
    if (!first.sent) throw new Error("first request was throttled");
    const second = await requestCode(env, EMAIL, T0 + RESEND_COOLDOWN_MS);
    if (!second.sent) throw new Error("second request was throttled");

    expect(second.code).not.toBe(first.code); // (overwhelmingly; not relied on)
    // Old code is gone: only the new row's hash is stored.
    expect(await rowCount()).toBe(1);
    // The prior code must NOT verify against the replaced row.
    expect(await verifyCode(env, EMAIL, first.code, T0 + RESEND_COOLDOWN_MS + 1000)).toBe(false);
    // The fresh code verifies.
    expect(await verifyCode(env, EMAIL, second.code, T0 + RESEND_COOLDOWN_MS + 2000)).toBe(true);
  });

  it("replacement resets the attempt budget", async () => {
    const first = await requestCode(env, EMAIL, T0);
    if (!first.sent) throw new Error("first request was throttled");
    // Burn the whole budget on the first code.
    const wrong = first.code === "000000" ? "999999" : "000000";
    for (let i = 0; i < MAX_ATTEMPTS; i++) {
      await verifyCode(env, EMAIL, wrong, T0 + 1000 + i);
    }
    expect(await verifyCode(env, EMAIL, first.code, T0 + 6000)).toBe(false); // exhausted

    // Fresh code after the cooldown: attempts reset to 0 and it verifies.
    const second = await requestCode(env, EMAIL, T0 + RESEND_COOLDOWN_MS);
    if (!second.sent) throw new Error("replacement request was throttled");
    expect(await verifyCode(env, EMAIL, second.code, T0 + RESEND_COOLDOWN_MS + 1000)).toBe(true);
  });
});
