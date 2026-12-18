// Synthetic image files for the metadata tests (SS-74). Each one is
// well-formed enough for the byte-level parser, with metadata blocks holding
// made-up markers (never a real place, person or device).

export const markers = {
  gps: "SYNTHETIC-GPS-51.5N",
  camera: "SYNTHETIC-CAMERA",
  comment: "SYNTHETIC-COMMENT",
  xmp: "SYNTHETIC-XMP-CREATOR",
  text: "SYNTHETIC-PNG-TEXT",
} as const;

const enc = new TextEncoder();

function bytes(...parts: (number[] | Uint8Array | string)[]): Uint8Array {
  const arrays = parts.map((p) => (typeof p === "string" ? enc.encode(p) : p instanceof Uint8Array ? p : new Uint8Array(p)));
  const out = new Uint8Array(arrays.reduce((n, a) => n + a.length, 0));
  let at = 0;
  for (const a of arrays) {
    out.set(a, at);
    at += a.length;
  }
  return out;
}

function u16be(n: number): number[] {
  return [(n >> 8) & 0xff, n & 0xff];
}

function u32be(n: number): number[] {
  return [(n >>> 24) & 0xff, (n >>> 16) & 0xff, (n >>> 8) & 0xff, n & 0xff];
}

function u32le(n: number): number[] {
  return [n & 0xff, (n >>> 8) & 0xff, (n >>> 16) & 0xff, (n >>> 24) & 0xff];
}

/** A little-endian TIFF block with IFD0 holding the orientation and a text tag, then the GPS marker. */
export function exifTiff(orientation: number, bigEndian = false): Uint8Array {
  const u16 = (n: number) => (bigEndian ? u16be(n) : [n & 0xff, (n >> 8) & 0xff]);
  const u32 = (n: number) => (bigEndian ? u32be(n) : u32le(n));
  const text = enc.encode(`${markers.camera}\0`);
  const textOffset = 8 + 2 + 2 * 12 + 4;
  return bytes(
    bigEndian ? "MM" : "II",
    u16(42),
    u32(8),
    u16(2),
    // Orientation (SHORT, 1 value).
    u16(0x0112),
    u16(3),
    u32(1),
    u16(orientation),
    [0, 0],
    // Make (ASCII), pointing at the text below.
    u16(0x010f),
    u16(2),
    u32(text.length),
    u32(textOffset),
    u32(0),
    text,
    markers.gps,
  );
}

function jpegSegment(marker: number, body: Uint8Array): Uint8Array {
  return bytes([0xff, marker], u16be(body.length + 2), body);
}

/** A JPEG with JFIF, EXIF (orientation and GPS marker), XMP, a comment, tables, a frame and a scan. */
export function syntheticJpeg(orientation = 6): Uint8Array {
  return bytes(
    [0xff, 0xd8],
    jpegSegment(0xe0, bytes("JFIF\0", [1, 1, 0, 0, 1, 0, 1, 0, 0])),
    jpegSegment(0xe1, bytes("Exif\0\0", exifTiff(orientation))),
    jpegSegment(0xe1, bytes("http://ns.adobe.com/xap/1.0/\0", markers.xmp)),
    jpegSegment(0xfe, enc.encode(markers.comment)),
    jpegSegment(0xdb, new Uint8Array(65)),
    jpegSegment(0xc0, bytes([8], u16be(2), u16be(2), [1, 1, 0x11, 0])),
    jpegSegment(0xc4, new Uint8Array(20)),
    jpegSegment(0xda, bytes([1, 1, 0, 0, 0x3f, 0])),
    // Scan data with a stuffed 0xFF and a restart marker inside.
    [0x12, 0xff, 0x00, 0x34, 0xff, 0xd0, 0x56],
    [0xff, 0xd9],
  );
}

/**
 * A JPEG whose JFIF segment carries a thumbnail and which has a JFXX APP0
 * segment holding a whole thumbnail JPEG, EXIF and GPS marker included.
 */
export function jpegWithJfxxThumbnail(): Uint8Array {
  const base = syntheticJpeg(1);
  const thumbnail = syntheticJpeg(6);
  const jfifWithThumb = jpegSegment(0xe0, bytes("JFIF\0", [1, 1, 0, 0, 1, 0, 1, 1, 1], [9, 9, 9]));
  const jfxx = jpegSegment(0xe0, bytes("JFXX\0", [0x10], thumbnail));
  // Replace the plain JFIF (bytes 2..20) with the thumbnail-carrying one, then the JFXX segment.
  return bytes(base.subarray(0, 2), jfifWithThumb, jfxx, base.subarray(20));
}

/** A JPEG with an Adobe APP14 segment that carries extra bytes (the GPS marker) after its header, and an unknown APP14. */
export function jpegWithAdobeExtras(): Uint8Array {
  const base = syntheticJpeg(1);
  const adobe = jpegSegment(0xee, bytes("Adobe", [0, 100], [0, 0], [0, 0], [1], markers.gps));
  const unknown = jpegSegment(0xee, bytes("NotAdobe", markers.camera));
  return bytes(base.subarray(0, 20), adobe, unknown, base.subarray(20));
}

/** A PNG whose eXIf chunk says the picture is turned (orientation 6). */
export function pngWithOrientation(orientation: number): Uint8Array {
  const png = syntheticPng();
  const ihdrEnd = 8 + 12 + 13;
  return bytes(png.subarray(0, ihdrEnd), pngChunk("eXIf", exifTiff(orientation)), png.subarray(ihdrEnd));
}

function crc32(data: Uint8Array): number {
  let c = 0xffffffff;
  for (const b of data) {
    c ^= b;
    for (let k = 0; k < 8; k++) c = c & 1 ? (c >>> 1) ^ 0xedb88320 : c >>> 1;
  }
  return (c ^ 0xffffffff) >>> 0;
}

export function pngChunk(type: string, body: Uint8Array): Uint8Array {
  const typed = bytes(type, body);
  return bytes(u32be(body.length), typed, u32be(crc32(typed)));
}

/** A 1×1 PNG with text, EXIF and time chunks around the picture. */
export function syntheticPng(): Uint8Array {
  return bytes(
    [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a],
    pngChunk("IHDR", bytes(u32be(1), u32be(1), [8, 2, 0, 0, 0])),
    pngChunk("tEXt", bytes("Comment\0", markers.text)),
    pngChunk("eXIf", exifTiff(1, true)),
    pngChunk("tIME", new Uint8Array(7)),
    pngChunk("IDAT", new Uint8Array([0x78, 0x9c, 0x63, 0x60, 0x60, 0x60, 0x00, 0x00, 0x00, 0x04, 0x00, 0x01])),
    pngChunk("IEND", new Uint8Array(0)),
  );
}

function webpChunk(type: string, body: Uint8Array): Uint8Array {
  return bytes(type, u32le(body.length), body, body.length % 2 ? [0] : []);
}

/** An extended WebP with EXIF (orientation 3) and XMP chunks, their VP8X flags set. */
export function syntheticWebp(): Uint8Array {
  const body = bytes(
    webpChunk("VP8X", bytes([0x10 | 0x08 | 0x04, 0, 0, 0], [0, 0, 0], [0, 0, 0])),
    webpChunk("VP8 ", new Uint8Array(11)),
    webpChunk("EXIF", exifTiff(3)),
    webpChunk("XMP ", enc.encode(markers.xmp)),
  );
  return bytes("RIFF", u32le(body.length + 4), "WEBP", body);
}

/** Whether `needle` appears anywhere in `haystack`, as ASCII. */
export function contains(haystack: Uint8Array, needle: string): boolean {
  const n = enc.encode(needle);
  outer: for (let i = 0; i + n.length <= haystack.length; i++) {
    for (let j = 0; j < n.length; j++) if (haystack[i + j] !== n[j]) continue outer;
    return true;
  }
  return false;
}
