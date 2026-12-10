import { describe, expect, it } from "vitest";
import {
  FAILURE_CEILING_MS,
  FAST_POLL_MS,
  FAST_WINDOW_MS,
  MAX_SILENT_FAILURES,
  SLOW_POLL_MS,
  hasInFlightAlbums,
  nextPollInterval,
} from "../src/app/use-album-revalidation";
import type { Album } from "../src/app/api";

describe("album revalidation bounding policy (task 6.4 / design D5)", () => {
  it("uses the fast poll interval inside the fast window with zero failures", () => {
    expect(nextPollInterval(0, 0)).toBe(FAST_POLL_MS);
    expect(nextPollInterval(60_000, 0)).toBe(FAST_POLL_MS);
    expect(nextPollInterval(FAST_WINDOW_MS - 1, 0)).toBe(FAST_POLL_MS);
  });

  it("transitions to the slow poll interval once the fast window has elapsed", () => {
    expect(nextPollInterval(FAST_WINDOW_MS, 0)).toBe(SLOW_POLL_MS);
    expect(nextPollInterval(FAST_WINDOW_MS + 10_000, 0)).toBe(SLOW_POLL_MS);
    expect(nextPollInterval(1_000_000, 0)).toBe(SLOW_POLL_MS);
  });

  it("doubles the interval on consecutive silent failures inside the fast window", () => {
    expect(nextPollInterval(0, 0)).toBe(10_000);
    expect(nextPollInterval(0, 1)).toBe(20_000);
    expect(nextPollInterval(0, 2)).toBe(40_000);
    expect(nextPollInterval(0, 3)).toBe(80_000);
    expect(nextPollInterval(0, 4)).toBe(160_000);
  });

  it("doubles the interval outside the fast window and caps at the failure ceiling", () => {
    expect(nextPollInterval(FAST_WINDOW_MS, 0)).toBe(60_000);
    expect(nextPollInterval(FAST_WINDOW_MS, 1)).toBe(120_000);
    expect(nextPollInterval(FAST_WINDOW_MS, 2)).toBe(240_000);
    // 60_000 * 2^3 = 480_000 -> capped at FAILURE_CEILING_MS (300_000)
    expect(nextPollInterval(FAST_WINDOW_MS, 3)).toBe(FAILURE_CEILING_MS);
    // 60_000 * 2^4 = 960_000 -> capped at FAILURE_CEILING_MS (300_000)
    expect(nextPollInterval(FAST_WINDOW_MS, 4)).toBe(FAILURE_CEILING_MS);
  });

  it("stops polling (returns null) once consecutive failures reach the ceiling", () => {
    expect(nextPollInterval(0, MAX_SILENT_FAILURES)).toBeNull();
    expect(nextPollInterval(FAST_WINDOW_MS, MAX_SILENT_FAILURES)).toBeNull();
    expect(nextPollInterval(1_000_000, MAX_SILENT_FAILURES + 1)).toBeNull();
  });

  it("treats preparing_quote and backing_up as in-flight for background polling", () => {
    const albumWithStatus = (status: Album["status"]): Album => ({
      id: 1,
      title: "Trip",
      description: null,
      createdAt: "2026-01-01 00:00:00",
      status,
      canPay: status === "awaiting_payment",
      shareLinks: [],
      stats: null,
      breakdown: null,
    });
    expect(hasInFlightAlbums(null)).toBe(false);
    expect(hasInFlightAlbums([albumWithStatus("preparing_quote")])).toBe(true);
    expect(hasInFlightAlbums([albumWithStatus("backing_up")])).toBe(true);
    expect(hasInFlightAlbums([albumWithStatus("awaiting_payment")])).toBe(false);
    expect(hasInFlightAlbums([albumWithStatus("completed")])).toBe(false);
    expect(hasInFlightAlbums([albumWithStatus("cancelled")])).toBe(false);
  });
});
