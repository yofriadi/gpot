/**
 * Byte/GB/TB unit convention for billing.
 *
 * DECIMAL units throughout — 1 GB = 10⁹ bytes, 1 TB = 10¹² bytes — matching
 * how Google One markets capacity and how Google Drive reports `size`. This is
 * deliberately NOT the binary GiB (2³⁰ bytes): a folder Drive reports as
 * "1.9 GB" is 1.9 × 10⁹ bytes, not 1.9 × 2³⁰, so a Finder/Explorer "1.5 GB"
 * (really 1.5 GiB) folder meters as ~1.6 GB here. Every billing conversion
 * (free band, bracket boundaries, byte ceilings, size display) MUST go through
 * these constants so exactly one convention exists in the codebase.
 */
export const BYTES_PER_GB = 1e9;
export const BYTES_PER_TB = 1e12;
