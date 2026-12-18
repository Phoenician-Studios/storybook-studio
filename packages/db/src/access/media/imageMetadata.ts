// Removing metadata from a photo (SS-74: "EXIF/location metadata stripped
// on upload"). A photo of a paper drawing can carry where and when it was
// taken (EXIF GPS and dates), the camera, the owner's name, editing history
// (XMP), comments and embedded thumbnails. None of it is kept: this rewrites
// the file with only the blocks needed to draw the picture, before anything
// else reads it (the clean-up service included), and again on every file we
// store from it.
//
// Pure byte handling, no decoding: PNG, JPEG and WebP only (what uploads
// accept). It works by allow-list: a block it doesn't know is dropped. The
// one value it reads before dropping EXIF is the orientation, so a phone
// photo can still be turned upright. A file it can't parse is refused.

export type StrippableType = "image/png" | "image/jpeg" | "image/webp";

/** EXIF orientation, 1 (upright) to 8. Anything else counts as 1. */
export type Orientation = 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8;

export interface StrippedImage {
  readonly bytes: Uint8Array;
  readonly contentType: StrippableType;
  /** The EXIF orientation the file had (1 when none), for turning it upright. */
  readonly orientation: Orientation;
}

/** The file isn't a well-formed PNG, JPEG or WebP of the type it claims. */
export class UnreadableImageError extends Error {
  constructor(readonly reason: string) {
    super("unreadable_image");
    this.name = "UnreadableImageError";
  }
}

/** Which of the accepted types these bytes are, by their signature, or null. */
export function sniffImageType(bytes: Uint8Array): StrippableType | null {
  if (bytes.length >= 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47 && bytes[4] === 0x0d && bytes[5] === 0x0a && bytes[6] === 0x1a && bytes[7] === 0x0a) {
    return "image/png";
  }
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "image/jpeg";
  if (bytes.length >= 12 && ascii(bytes, 0, 4) === "RIFF" && ascii(bytes, 8, 4) === "WEBP") return "image/webp";
  return null;
}

/**
 * The same picture with every metadata block removed. Refuses bytes that
 * aren't the claimed type, or that it can't parse.
 */
export function stripImageMetadata(bytes: Uint8Array, claimedType: string): StrippedImage {
  const type = sniffImageType(bytes);
  if (type === null || type !== claimedType) throw new UnreadableImageError("type_mismatch");
  if (type === "image/png") return stripPng(bytes);
  if (type === "image/jpeg") return stripJpeg(bytes);
  return stripWebp(bytes);
}

function ascii(bytes: Uint8Array, at: number, length: number): string {
  let out = "";
  for (let i = at; i < at + length && i < bytes.length; i++) out += String.fromCharCode(bytes[i] ?? 0);
  return out;
}

function u16be(b: Uint8Array, at: number): number {
  return ((b[at] ?? 0) << 8) | (b[at + 1] ?? 0);
}

function u32be(b: Uint8Array, at: number): number {
  return (((b[at] ?? 0) << 24) | ((b[at + 1] ?? 0) << 16) | ((b[at + 2] ?? 0) << 8) | (b[at + 3] ?? 0)) >>> 0;
}

function u32le(b: Uint8Array, at: number): number {
  return ((b[at] ?? 0) | ((b[at + 1] ?? 0) << 8) | ((b[at + 2] ?? 0) << 16) | ((b[at + 3] ?? 0) << 24)) >>> 0;
}

function concat(parts: readonly Uint8Array[]): Uint8Array {
  let length = 0;
  for (const p of parts) length += p.length;
  const out = new Uint8Array(length);
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

// ---- PNG -------------------------------------------------------------------

/**
 * Chunks that draw the picture. Everything else goes: text (tEXt, zTXt,
 * iTXt), EXIF (eXIf), the time (tIME), ICC profiles (iCCP, which carry a
 * name), animation frames and any private chunk.
 */
const keptPngChunks: ReadonlySet<string> = new Set(["IHDR", "PLTE", "IDAT", "IEND", "tRNS", "gAMA", "cHRM", "sRGB", "sBIT"]);

function stripPng(bytes: Uint8Array): StrippedImage {
  const parts: Uint8Array[] = [bytes.subarray(0, 8)];
  let orientation: Orientation = 1;
  let sawExif = false;
  let at = 8;
  let sawHeader = false;
  let sawEnd = false;
  while (at + 12 <= bytes.length) {
    const length = u32be(bytes, at);
    const type = ascii(bytes, at + 4, 4);
    const end = at + 12 + length;
    if (end > bytes.length || length > 0x7fffffff) throw new UnreadableImageError("png_chunk");
    if (!sawHeader && type !== "IHDR") throw new UnreadableImageError("png_header");
    if (type === "IHDR") sawHeader = true;
    // The orientation is read before eXIf goes (Codex, PR #88), so a rotated PNG is still turned upright.
    // PNG allows one eXIf chunk: the first one counts.
    if (type === "eXIf" && !sawExif) {
      sawExif = true;
      const body = bytes.subarray(at + 8, at + 8 + length);
      orientation = exifOrientation(ascii(body, 0, 6) === "Exif\0\0" ? body.subarray(6) : body);
    }
    if (keptPngChunks.has(type)) parts.push(bytes.subarray(at, end));
    at = end;
    if (type === "IEND") {
      sawEnd = true;
      break;
    }
  }
  if (!sawHeader || !sawEnd) throw new UnreadableImageError("png_truncated");
  return { bytes: concat(parts), contentType: "image/png", orientation };
}

// ---- JPEG ------------------------------------------------------------------

/**
 * Markers kept: the frame, tables, scans and restart interval. JFIF (APP0)
 * and Adobe (APP14) are rewritten to their fixed headers (`cleanJfif`,
 * `cleanAdobe`); no other APPn is ever kept whole. Dropped: any other APP0 (JFXX thumbnails can
 * hold a whole JPEG with its own EXIF), APP1 (EXIF with GPS, XMP), APP2
 * (ICC, MPF thumbnails), APP3 to APP13 (APP13 holds IPTC: names, places),
 * APP15 and comments (COM).
 */
function keptJpegMarker(marker: number): boolean {
  if (marker >= 0xe0 && marker <= 0xef) return false;
  if (marker === 0xfe) return false;
  return true;
}

function stripJpeg(bytes: Uint8Array): StrippedImage {
  const parts: Uint8Array[] = [bytes.subarray(0, 2)];
  let orientation: Orientation = 1;
  let at = 2;
  let sawFrame = false;
  let sawEnd = false;
  while (at < bytes.length) {
    if (bytes[at] !== 0xff) throw new UnreadableImageError("jpeg_marker");
    // Fill bytes (0xFF repeated) before a marker.
    while (bytes[at + 1] === 0xff) at++;
    const marker = bytes[at + 1] ?? 0;
    if (marker === 0xd9) {
      parts.push(bytes.subarray(at, at + 2));
      sawEnd = true;
      break;
    }
    if (marker >= 0xd0 && marker <= 0xd7) throw new UnreadableImageError("jpeg_restart");
    const length = u16be(bytes, at + 2);
    if (length < 2 || at + 2 + length > bytes.length) throw new UnreadableImageError("jpeg_segment");
    const segmentEnd = at + 2 + length;
    if ((marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc)) sawFrame = true;
    if (marker === 0xe1 && ascii(bytes, at + 4, 6) === "Exif\0\0") orientation = exifOrientation(bytes.subarray(at + 10, segmentEnd));
    if (marker === 0xe0) {
      const jfif = cleanJfif(bytes.subarray(at, segmentEnd));
      if (jfif) parts.push(jfif);
    } else if (marker === 0xee) {
      const adobe = cleanAdobe(bytes.subarray(at, segmentEnd));
      if (adobe) parts.push(adobe);
    } else if (keptJpegMarker(marker)) parts.push(bytes.subarray(at, segmentEnd));
    at = segmentEnd;
    if (marker === 0xda) {
      // Entropy-coded data runs to the next marker that isn't a stuffed byte or a restart.
      const scanStart = at;
      while (at + 1 < bytes.length) {
        if (bytes[at] === 0xff) {
          const next = bytes[at + 1] ?? 0;
          if (next !== 0x00 && !(next >= 0xd0 && next <= 0xd7) && next !== 0xff) break;
        }
        at++;
      }
      if (at + 1 >= bytes.length) throw new UnreadableImageError("jpeg_truncated");
      parts.push(bytes.subarray(scanStart, at));
    }
  }
  if (!sawFrame || !sawEnd) throw new UnreadableImageError("jpeg_truncated");
  return { bytes: concat(parts), contentType: "image/jpeg", orientation };
}

/**
 * A JFIF APP0 segment cut down to its fixed header (version, units, pixel
 * density) with no thumbnail: 0 × 0 and no thumbnail bytes. Any other APP0
 * (JFXX extension thumbnails, anything unknown) gives null and is dropped.
 */
function cleanJfif(segment: Uint8Array): Uint8Array | null {
  if (segment.length < 18 || ascii(segment, 4, 5) !== "JFIF\0") return null;
  const out = new Uint8Array(18);
  out.set(segment.subarray(0, 16), 0);
  out[2] = 0;
  out[3] = 16;
  out[16] = 0;
  out[17] = 0;
  return out;
}

/**
 * An Adobe APP14 segment cut down to its fixed 12-byte body ("Adobe",
 * version, two flag words, colour transform), which tells a decoder how to
 * read CMYK and YCCK colours. Anything after it, or any other APP14, gives
 * null and is dropped (Codex, PR #88).
 */
function cleanAdobe(segment: Uint8Array): Uint8Array | null {
  if (segment.length < 16 || ascii(segment, 4, 5) !== "Adobe") return null;
  const out = new Uint8Array(16);
  out.set(segment.subarray(0, 16), 0);
  out[2] = 0;
  out[3] = 14;
  return out;
}

/** The orientation tag (0x0112) of IFD0 in a TIFF-structured EXIF block, or 1. */
export function exifOrientation(tiff: Uint8Array): Orientation {
  if (tiff.length < 8) return 1;
  const little = tiff[0] === 0x49 && tiff[1] === 0x49;
  const big = tiff[0] === 0x4d && tiff[1] === 0x4d;
  if (!little && !big) return 1;
  const u16 = (at: number) => (little ? (tiff[at] ?? 0) | ((tiff[at + 1] ?? 0) << 8) : u16be(tiff, at));
  const u32 = (at: number) => (little ? u32le(tiff, at) : u32be(tiff, at));
  const ifd = u32(4);
  if (ifd + 2 > tiff.length) return 1;
  const count = u16(ifd);
  for (let i = 0; i < count; i++) {
    const entry = ifd + 2 + i * 12;
    if (entry + 12 > tiff.length) return 1;
    if (u16(entry) === 0x0112) {
      const value = u16(entry + 8);
      return value >= 1 && value <= 8 ? (value as Orientation) : 1;
    }
  }
  return 1;
}

// ---- WebP ------------------------------------------------------------------

/** Chunks that draw a still picture. EXIF, XMP and ICCP go; animations are refused. */
const keptWebpChunks: ReadonlySet<string> = new Set(["VP8 ", "VP8L", "VP8X", "ALPH"]);

function stripWebp(bytes: Uint8Array): StrippedImage {
  const riffSize = u32le(bytes, 4);
  if (riffSize + 8 > bytes.length || riffSize < 4) throw new UnreadableImageError("webp_size");
  const end = riffSize + 8;
  const kept: Uint8Array[] = [];
  let orientation: Orientation = 1;
  let sawImage = false;
  let at = 12;
  while (at + 8 <= end) {
    const type = ascii(bytes, at, 4);
    const size = u32le(bytes, at + 4);
    const chunkEnd = at + 8 + size + (size % 2);
    if (at + 8 + size > end) throw new UnreadableImageError("webp_chunk");
    if (type === "ANIM" || type === "ANMF") throw new UnreadableImageError("webp_animated");
    if (type === "EXIF") {
      const body = bytes.subarray(at + 8, at + 8 + size);
      orientation = exifOrientation(ascii(body, 0, 6) === "Exif\0\0" ? body.subarray(6) : body);
    }
    if (type === "VP8 " || type === "VP8L") sawImage = true;
    if (keptWebpChunks.has(type)) {
      const chunk = bytes.slice(at, Math.min(chunkEnd, end));
      // VP8X flags: clear ICC (0x20), EXIF (0x08), XMP (0x04) and animation (0x02); keep alpha (0x10).
      if (type === "VP8X" && chunk.length > 8) chunk[8] = (chunk[8] ?? 0) & 0x10;
      kept.push(chunk);
    }
    at = chunkEnd;
  }
  if (!sawImage) throw new UnreadableImageError("webp_no_image");
  const body = concat(kept);
  const header = new Uint8Array(12);
  header.set(bytes.subarray(0, 4), 0);
  const size = body.length + 4;
  header[4] = size & 0xff;
  header[5] = (size >>> 8) & 0xff;
  header[6] = (size >>> 16) & 0xff;
  header[7] = (size >>> 24) & 0xff;
  header.set(bytes.subarray(8, 12), 8);
  return { bytes: concat([header, body]), contentType: "image/webp", orientation };
}
