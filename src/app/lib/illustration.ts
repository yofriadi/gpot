/**
 * Seeded-illustration helpers shared by the album detail hero and the
 * no-albums empty state, so the two stay visually consistent: mulberry32
 * deterministic PRNG plus the M3 container-tone palettes. The detail page
 * seeds per album id; the empty state uses a fixed seed (design D2).
 */

/** Deterministic 0..1 PRNG (mulberry32) seeded by the album id. */
export function seededRandom(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export const ILLUSTRATION_BACKGROUNDS = [
  "fill-secondary-container",
  "fill-tertiary-container",
  "fill-accent",
  "fill-muted",
] as const;

export const ILLUSTRATION_SHAPES = [
  "fill-primary",
  "fill-tertiary-container",
  "fill-secondary",
  "fill-error-container-muted",
] as const;
