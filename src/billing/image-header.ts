/**
 * Pure, dependency-free image/RAW header dimension parser.
 *
 * Used as a fallback when Google Drive's `files.get` omits `imageMediaMetadata`
 * (common on ~1% of bulk uploads and camera RAWs like Nikon NEF). Reads only
 * bounded byte ranges (fetched via HTTP Range) to extract positive integer
 * pixel dimensions without downloading multi-megabyte files.
 *
 * Supported containers:
 *  - JPEG (SOF0..SOF15 markers, skipping DHT/DAC/JPG)
 *  - PNG  (IHDR chunk)
 *  - GIF  (GIF87a / GIF89a logical screen descriptor)
 *  - WebP (RIFF/WEBP — VP8, VP8L, VP8X)
 *  - TIFF & TIFF-based RAWs (II* / MM*, including Nikon NEF, DNG, CR2, ARW,
 *    PEF, and Olympus ORF IIRO): walks chained IFDs, SubIFDs (0x014A), and
 *    ExifIFD (0x8769). Never accepts a `NewSubfileType === 1` reduced-res
 *    thumbnail as the image's dimensions; when SubIFD offsets lie beyond the
 *    initial header window (common in Nikon NEF), `probeImageDimensions`
 *    issues bounded follow-up Range reads directly at those SubIFD offsets.
 *  - ISOBMFF (HEIC / HEIF / AVIF / Canon CR3): walks `meta` → `iprp` → `ipco`
 *    → `ispe` boxes and returns the largest spatial extent.
 */

export interface ImageDimensions {
  width: number;
  height: number;
}

/** 128 KiB covers large EXIF/XMP/ICC headers before JPEG SOF and TIFF IFD0. */
export const IMAGE_HEADER_PROBE_BYTES = 131_072;
/** 4 KiB comfortably holds any single TIFF SubIFD directory table. */
const SUBIFD_READ_BYTES = 4_096;
/** Coalesce nearby out-of-range SubIFD offsets into one Range request. */
const SUBIFD_COALESCE_MAX_SPAN = 65_536;
/** Cap follow-up Range requests per file to protect Worker subrequest budget. */
const MAX_SUBIFD_FOLLOWUP_FETCHES = 2;

const MAX_IFDS_VISITED = 32;
const MAX_ISOBMFF_BOXES = 256;

function validDims(width: number, height: number): ImageDimensions | null {
  if (
    Number.isSafeInteger(width) &&
    Number.isSafeInteger(height) &&
    width > 0 &&
    height > 0 &&
    width <= 1_000_000 &&
    height <= 1_000_000
  ) {
    return { width, height };
  }
  return null;
}

function u16(buf: Uint8Array, offset: number, le: boolean): number {
  return le
    ? buf[offset] | (buf[offset + 1] << 8)
    : (buf[offset] << 8) | buf[offset + 1];
}

function u32(buf: Uint8Array, offset: number, le: boolean): number {
  return le
    ? (buf[offset] |
        (buf[offset + 1] << 8) |
        (buf[offset + 2] << 16) |
        (buf[offset + 3] << 24)) >>>
        0
    : ((buf[offset] << 24) |
        (buf[offset + 1] << 16) |
        (buf[offset + 2] << 8) |
        buf[offset + 3]) >>>
        0;
}

function ascii(buf: Uint8Array, offset: number, length: number): string {
  if (offset < 0 || offset + length > buf.length) return "";
  let out = "";
  for (let i = 0; i < length; i += 1) out += String.fromCharCode(buf[offset + i]);
  return out;
}

function pickLarger(cur: ImageDimensions | null, cand: ImageDimensions): ImageDimensions {
  if (!cur) return cand;
  return cand.width * cand.height > cur.width * cur.height ? cand : cur;
}

// ---------------------------------------------------------------------- PNG
function parsePng(buf: Uint8Array): ImageDimensions | null {
  if (buf.length < 24) return null;
  if (
    buf[0] !== 0x89 ||
    buf[1] !== 0x50 ||
    buf[2] !== 0x4e ||
    buf[3] !== 0x47 ||
    buf[4] !== 0x0d ||
    buf[5] !== 0x0a ||
    buf[6] !== 0x1a ||
    buf[7] !== 0x0a
  ) {
    return null;
  }
  if (ascii(buf, 12, 4) !== "IHDR") return null;
  return validDims(u32(buf, 16, false), u32(buf, 20, false));
}

// ---------------------------------------------------------------------- GIF
function parseGif(buf: Uint8Array): ImageDimensions | null {
  if (buf.length < 10) return null;
  const sig = ascii(buf, 0, 6);
  if (sig !== "GIF87a" && sig !== "GIF89a") return null;
  return validDims(u16(buf, 6, true), u16(buf, 8, true));
}

// --------------------------------------------------------------------- WebP
function parseWebp(buf: Uint8Array): ImageDimensions | null {
  if (buf.length < 30) return null;
  if (ascii(buf, 0, 4) !== "RIFF" || ascii(buf, 8, 4) !== "WEBP") return null;
  const chunk = ascii(buf, 12, 4);
  if (chunk === "VP8X") {
    const w = 1 + (buf[24] | (buf[25] << 8) | (buf[26] << 16));
    const h = 1 + (buf[27] | (buf[28] << 8) | (buf[29] << 16));
    return validDims(w, h);
  }
  if (chunk === "VP8L") {
    if (buf.length < 25 || buf[20] !== 0x2f) return null;
    const bits = u32(buf, 21, true);
    return validDims((bits & 0x3fff) + 1, ((bits >>> 14) & 0x3fff) + 1);
  }
  if (chunk === "VP8 ") {
    if (buf.length < 30) return null;
    if (buf[23] !== 0x9d || buf[24] !== 0x01 || buf[25] !== 0x2a) return null;
    const w = u16(buf, 26, true) & 0x3fff;
    const h = u16(buf, 28, true) & 0x3fff;
    return validDims(w, h);
  }
  return null;
}

// --------------------------------------------------------------------- JPEG
const SOF_MARKERS = new Set([
  0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf,
]);

function parseJpeg(buf: Uint8Array): ImageDimensions | null {
  if (buf.length < 4 || buf[0] !== 0xff || buf[1] !== 0xd8) return null;
  let pos = 2;
  while (pos + 1 < buf.length) {
    if (buf[pos] !== 0xff) return null;
    while (pos < buf.length && buf[pos] === 0xff) pos += 1;
    if (pos >= buf.length) return null;
    const marker = buf[pos];
    pos += 1;
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd8)) continue;
    if (marker === 0xd9 || marker === 0xda) return null;
    if (pos + 2 > buf.length) return null;
    const segLen = u16(buf, pos, false);
    if (segLen < 2) return null;
    if (SOF_MARKERS.has(marker)) {
      if (pos + 7 > buf.length) return null;
      const height = u16(buf, pos + 3, false);
      const width = u16(buf, pos + 5, false);
      return validDims(width, height);
    }
    pos += segLen;
  }
  return null;
}

// ---------------------------------------------------- TIFF / NEF / DNG / CR2
function readTiffIntValues(
  buf: Uint8Array,
  bufBaseOffset: number,
  le: boolean,
  type: number,
  count: number,
  localValuePos: number,
): number[] {
  const elemSize = type === 3 ? 2 : type === 4 || type === 13 ? 4 : 0;
  if (elemSize === 0 || count === 0 || count > 64) return [];
  const totalBytes = elemSize * count;
  const localStart =
    totalBytes <= 4
      ? localValuePos
      : u32(buf, localValuePos, le) - bufBaseOffset;
  if (localStart < 0 || localStart + totalBytes > buf.length) return [];
  const values: number[] = [];
  for (let i = 0; i < count; i += 1) {
    const p = localStart + i * elemSize;
    values.push(elemSize === 2 ? u16(buf, p, le) : u32(buf, p, le));
  }
  return values;
}

interface ParsedIfd {
  dims: ImageDimensions | null;
  /** True when NewSubfileType === 0 (explicit full-resolution image). */
  isFullRes: boolean;
  /** True when NewSubfileType === 1 (reduced-resolution thumbnail/preview). */
  isReducedRes: boolean;
  exifDims: ImageDimensions | null;
  subIfdOffsets: number[];
  exifOffsets: number[];
  nextIfdOffset: number;
}

function parseSingleIfd(
  buf: Uint8Array,
  bufBaseOffset: number,
  fileOffset: number,
  le: boolean,
  isExif: boolean,
): ParsedIfd | null {
  const local = fileOffset - bufBaseOffset;
  if (local < 0 || local + 2 > buf.length) return null;
  const entryCount = u16(buf, local, le);
  if (entryCount === 0 || entryCount > 512) return null;
  const entriesEnd = local + 2 + entryCount * 12;
  if (entriesEnd > buf.length) return null;

  let width: number | null = null;
  let height: number | null = null;
  let subfileType: number | null = null;
  let exifW: number | null = null;
  let exifH: number | null = null;
  const subIfdOffsets: number[] = [];
  const exifOffsets: number[] = [];

  for (let i = 0; i < entryCount; i += 1) {
    const e = local + 2 + i * 12;
    const tag = u16(buf, e, le);
    const type = u16(buf, e + 2, le);
    const count = u32(buf, e + 4, le);
    const valPos = e + 8;

    if (tag === 0x00fe) {
      const vals = readTiffIntValues(buf, bufBaseOffset, le, type, count, valPos);
      if (vals.length > 0) subfileType = vals[0];
    } else if (tag === 0x0100) {
      const vals = readTiffIntValues(buf, bufBaseOffset, le, type, count, valPos);
      if (vals.length > 0) width = vals[0];
    } else if (tag === 0x0101) {
      const vals = readTiffIntValues(buf, bufBaseOffset, le, type, count, valPos);
      if (vals.length > 0) height = vals[0];
    } else if (tag === 0x014a) {
      for (const off of readTiffIntValues(buf, bufBaseOffset, le, type, count, valPos)) {
        if (off > 0) subIfdOffsets.push(off);
      }
    } else if (tag === 0x8769) {
      for (const off of readTiffIntValues(buf, bufBaseOffset, le, type, count, valPos)) {
        if (off > 0) exifOffsets.push(off);
      }
    } else if (isExif && tag === 0xa002) {
      const vals = readTiffIntValues(buf, bufBaseOffset, le, type, count, valPos);
      if (vals.length > 0) exifW = vals[0];
    } else if (isExif && tag === 0xa003) {
      const vals = readTiffIntValues(buf, bufBaseOffset, le, type, count, valPos);
      if (vals.length > 0) exifH = vals[0];
    }
  }

  const nextIfdOffset =
    !isExif && entriesEnd + 4 <= buf.length ? u32(buf, entriesEnd, le) : 0;

  return {
    dims: !isExif && width !== null && height !== null ? validDims(width, height) : null,
    isFullRes: subfileType === 0,
    isReducedRes: subfileType !== null && (subfileType & 1) === 1,
    exifDims: isExif && exifW !== null && exifH !== null ? validDims(exifW, exifH) : null,
    subIfdOffsets,
    exifOffsets,
    nextIfdOffset,
  };
}

interface TiffScanResult {
  le: boolean;
  bestFullRes: ImageDimensions | null;
  bestUntagged: ImageDimensions | null;
  exifDims: ImageDimensions | null;
  /** Out-of-range IFD/SubIFD file offsets that could not be read from the initial buffer. */
  missingSubIfds: number[];
  missingExifIfds: number[];
}

function detectTiffEndianness(buf: Uint8Array): boolean | null {
  if (buf.length < 8) return null;
  if (buf[0] === 0x49 && buf[1] === 0x49) {
    const magic = u16(buf, 2, true);
    return magic === 42 || magic === 0x4f52 ? true : null;
  }
  if (buf[0] === 0x4d && buf[1] === 0x4d) {
    return u16(buf, 2, false) === 42 ? false : null;
  }
  return null;
}

function scanTiffInitial(buf: Uint8Array): TiffScanResult | null {
  const le = detectTiffEndianness(buf);
  if (le === null) return null;

  const firstIfd = u32(buf, 4, le);
  const queue: { offset: number; isExif: boolean }[] = [{ offset: firstIfd, isExif: false }];
  const visited = new Set<number>();
  const missingSubIfds = new Set<number>();
  const missingExifIfds = new Set<number>();

  let bestFullRes: ImageDimensions | null = null;
  let bestUntagged: ImageDimensions | null = null;
  let exifDims: ImageDimensions | null = null;

  while (queue.length > 0 && visited.size < MAX_IFDS_VISITED) {
    const { offset, isExif } = queue.shift()!;
    if (offset === 0 || visited.has(offset)) continue;
    visited.add(offset);

    const parsed = parseSingleIfd(buf, 0, offset, le, isExif);
    if (!parsed) {
      if (offset >= buf.length) {
        if (isExif) missingExifIfds.add(offset);
        else missingSubIfds.add(offset);
      }
      continue;
    }

    if (parsed.dims) {
      if (parsed.isFullRes) bestFullRes = pickLarger(bestFullRes, parsed.dims);
      else if (!parsed.isReducedRes) bestUntagged = pickLarger(bestUntagged, parsed.dims);
    }
    if (parsed.exifDims) exifDims = pickLarger(exifDims, parsed.exifDims);

    for (const sub of parsed.subIfdOffsets) {
      if (!visited.has(sub)) queue.push({ offset: sub, isExif: false });
    }
    for (const ex of parsed.exifOffsets) {
      if (!visited.has(ex)) queue.push({ offset: ex, isExif: true });
    }
    if (parsed.nextIfdOffset !== 0 && !visited.has(parsed.nextIfdOffset)) {
      queue.push({ offset: parsed.nextIfdOffset, isExif: false });
    }
  }

  return {
    le,
    bestFullRes,
    bestUntagged,
    exifDims,
    missingSubIfds: [...missingSubIfds].sort((a, b) => a - b),
    missingExifIfds: [...missingExifIfds].sort((a, b) => a - b),
  };
}

function resolveTiffResult(scan: TiffScanResult): ImageDimensions | null {
  if (scan.bestFullRes) return scan.bestFullRes;
  if (scan.bestUntagged && scan.exifDims) return pickLarger(scan.bestUntagged, scan.exifDims);
  return scan.bestUntagged ?? scan.exifDims;
}

function parseTiff(buf: Uint8Array): ImageDimensions | null {
  const scan = scanTiffInitial(buf);
  return scan ? resolveTiffResult(scan) : null;
}

// ----------------------------------------- ISOBMFF (HEIC / HEIF / AVIF / CR3)
const ISOBMFF_CONTAINERS = new Set(["meta", "iprp", "ipco", "moov", "trak", "mdia", "minf", "stbl"]);

function parseIsobmff(buf: Uint8Array): ImageDimensions | null {
  if (buf.length < 12 || ascii(buf, 4, 4) !== "ftyp") return null;
  let best: ImageDimensions | null = null;
  let visited = 0;

  const walk = (start: number, end: number) => {
    let pos = start;
    while (pos + 8 <= end && visited < MAX_ISOBMFF_BOXES) {
      visited += 1;
      let size = u32(buf, pos, false);
      const type = ascii(buf, pos + 4, 4);
      let headerSize = 8;
      if (size === 1) {
        if (pos + 16 > end) break;
        const hi = u32(buf, pos + 8, false);
        const lo = u32(buf, pos + 12, false);
        if (hi > 0) break;
        size = lo;
        headerSize = 16;
      } else if (size === 0) {
        size = end - pos;
      }
      if (size < headerSize) break;
      const boxEnd = Math.min(end, pos + size);
      const payloadStart = pos + headerSize;

      if (type === "ispe" && payloadStart + 12 <= boxEnd) {
        const w = u32(buf, payloadStart + 4, false);
        const h = u32(buf, payloadStart + 8, false);
        const dims = validDims(w, h);
        if (dims) best = pickLarger(best, dims);
      } else if (ISOBMFF_CONTAINERS.has(type)) {
        const childStart = type === "meta" ? payloadStart + 4 : payloadStart;
        if (childStart < boxEnd) walk(childStart, boxEnd);
      }
      pos = pos + size;
    }
  };

  walk(0, buf.length);
  return best;
}

/**
 * Extracts positive integer image dimensions from a single leading byte buffer,
 * or returns `null` when unrecognized, truncated before full-resolution
 * dimensions appear, or corrupt. Never returns a reduced-resolution TIFF
 * thumbnail (`NewSubfileType === 1`).
 */
export function parseImageDimensions(buf: Uint8Array): ImageDimensions | null {
  if (buf.length < 8) return null;
  return (
    parseJpeg(buf) ??
    parseTiff(buf) ??
    parsePng(buf) ??
    parseWebp(buf) ??
    parseGif(buf) ??
    parseIsobmff(buf)
  );
}

/** Groups sorted file offsets into coalesced Range windows (≤64 KiB each). */
function groupOffsets(offsets: number[]): { start: number; length: number; targets: number[] }[] {
  const groups: { start: number; length: number; targets: number[] }[] = [];
  for (const off of offsets) {
    const last = groups[groups.length - 1];
    if (last && off - last.start + SUBIFD_READ_BYTES <= SUBIFD_COALESCE_MAX_SPAN) {
      last.targets.push(off);
      last.length = Math.max(last.length, off - last.start + SUBIFD_READ_BYTES);
    } else {
      groups.push({ start: off, length: SUBIFD_READ_BYTES, targets: [off] });
    }
  }
  return groups;
}

/**
 * Multi-range dimension probe for Drive files missing `imageMediaMetadata`.
 * Starts with one 128 KiB read at byte 0; for TIFF/RAW files (like Nikon NEF)
 * whose full-resolution SubIFD lives past 128 KiB, issues at most 2 small
 * targeted Range reads directly at those SubIFD offsets.
 */
export async function probeImageDimensions(
  fetchRange: (start: number, length: number) => Promise<Uint8Array | null>,
): Promise<ImageDimensions | null> {
  const head = await fetchRange(0, IMAGE_HEADER_PROBE_BYTES);
  if (!head || head.length < 8) return null;

  const nonTiff =
    parseJpeg(head) ??
    parsePng(head) ??
    parseWebp(head) ??
    parseGif(head) ??
    parseIsobmff(head);
  if (nonTiff) return nonTiff;

  const scan = scanTiffInitial(head);
  if (!scan) return null;
  if (scan.bestFullRes) return scan.bestFullRes;

  // If full-resolution SubIFDs were located beyond the 128 KiB head buffer
  // (typical for Nikon NEF where SubIFDs sit after the embedded preview JPEG),
  // fetch only those SubIFD tables directly.
  const followups = [
    ...scan.missingSubIfds.map((offset) => ({ offset, isExif: false })),
    ...scan.missingExifIfds.map((offset) => ({ offset, isExif: true })),
  ];
  const groups = groupOffsets(followups.map((f) => f.offset));
  const isExifByOffset = new Map(followups.map((f) => [f.offset, f.isExif]));

  let fetches = 0;
  for (const group of groups) {
    if (fetches >= MAX_SUBIFD_FOLLOWUP_FETCHES) break;
    fetches += 1;
    const slice = await fetchRange(group.start, group.length);
    if (!slice || slice.length < 2) continue;
    for (const target of group.targets) {
      const parsed = parseSingleIfd(
        slice,
        group.start,
        target,
        scan.le,
        isExifByOffset.get(target) === true,
      );
      if (!parsed) continue;
      if (parsed.dims) {
        if (parsed.isFullRes) scan.bestFullRes = pickLarger(scan.bestFullRes, parsed.dims);
        else if (!parsed.isReducedRes) scan.bestUntagged = pickLarger(scan.bestUntagged, parsed.dims);
      }
      if (parsed.exifDims) scan.exifDims = pickLarger(scan.exifDims, parsed.exifDims);
    }
    if (scan.bestFullRes) return scan.bestFullRes;
  }

  return resolveTiffResult(scan);
}
