import { describe, expect, it } from "vitest";
import { exifOrientation, sniffImageType, stripImageMetadata, UnreadableImageError } from "../src/access/media/imageMetadata";
import { contains, exifTiff, jpegWithAdobeExtras, jpegWithJfxxThumbnail, pngWithOrientation, markers, pngChunk, syntheticJpeg, syntheticPng, syntheticWebp } from "./imageFixtures";

// Metadata removal (SS-74: "EXIF/location metadata stripped on upload").
// Synthetic files only.

const everyMarker = Object.values(markers);

describe("stripImageMetadata", () => {
  it("drops EXIF (GPS, camera), XMP and comments from a JPEG and keeps the orientation to turn it upright", () => {
    const input = syntheticJpeg(6);
    for (const m of [markers.gps, markers.camera, markers.xmp, markers.comment]) expect(contains(input, m)).toBe(true);
    const out = stripImageMetadata(input, "image/jpeg");
    expect(out.contentType).toBe("image/jpeg");
    expect(out.orientation).toBe(6);
    for (const m of everyMarker) expect(contains(out.bytes, m)).toBe(false);
    expect(contains(out.bytes, "Exif")).toBe(false);
    // The picture's own segments are kept: JFIF, the frame, the scan (with its stuffed bytes) and the end.
    expect(contains(out.bytes, "JFIF")).toBe(true);
    expect([...out.bytes.slice(0, 2)]).toEqual([0xff, 0xd8]);
    expect([...out.bytes.slice(-2)]).toEqual([0xff, 0xd9]);
    expect(out.bytes.length).toBeLessThan(input.length);
    // Stripping again changes nothing.
    expect(stripImageMetadata(out.bytes, "image/jpeg").bytes).toEqual(out.bytes);
  });

  it("drops a JFXX thumbnail (a whole JPEG with its own EXIF) and cuts JFIF down to its header (Codex, PR #88)", () => {
    const input = jpegWithJfxxThumbnail();
    expect(contains(input, markers.gps)).toBe(true);
    expect(contains(input, "JFXX")).toBe(true);
    const out = stripImageMetadata(input, "image/jpeg");
    for (const m of everyMarker) expect(contains(out.bytes, m)).toBe(false);
    expect(contains(out.bytes, "Exif")).toBe(false);
    expect(contains(out.bytes, "JFXX")).toBe(false);
    // The JFIF segment stays, 16 bytes long with no thumbnail.
    const at = out.bytes.indexOf(0xe0) - 1;
    expect([out.bytes[at], out.bytes[at + 1], out.bytes[at + 2], out.bytes[at + 3]]).toEqual([0xff, 0xe0, 0, 16]);
    expect([out.bytes[at + 16], out.bytes[at + 17]]).toEqual([0, 0]);
  });

  it("keeps only the Adobe APP14 header and drops anything after it, and any other APP14 (Codex, PR #88)", () => {
    const input = jpegWithAdobeExtras();
    expect(contains(input, markers.gps)).toBe(true);
    const out = stripImageMetadata(input, "image/jpeg");
    for (const m of everyMarker) expect(contains(out.bytes, m)).toBe(false);
    expect(contains(out.bytes, "NotAdobe")).toBe(false);
    // One Adobe segment, 14 bytes long, with its colour transform kept.
    const at = out.bytes.findIndex((b, i) => b === 0xff && out.bytes[i + 1] === 0xee);
    expect([out.bytes[at + 2], out.bytes[at + 3]]).toEqual([0, 14]);
    expect(out.bytes[at + 15]).toBe(1);
    expect(out.bytes.findIndex((b, i) => i > at && b === 0xff && out.bytes[i + 1] === 0xee)).toBe(-1);
  });

  it("reads a PNG's eXIf orientation before dropping it (Codex, PR #88)", () => {
    const out = stripImageMetadata(pngWithOrientation(6), "image/png");
    expect(out.orientation).toBe(6);
    expect(contains(out.bytes, "eXIf")).toBe(false);
    expect(contains(out.bytes, markers.gps)).toBe(false);
  });

  it("drops text, EXIF and time chunks from a PNG", () => {
    const input = syntheticPng();
    const out = stripImageMetadata(input, "image/png");
    expect(out.orientation).toBe(1);
    for (const m of everyMarker) expect(contains(out.bytes, m)).toBe(false);
    for (const chunk of ["tEXt", "eXIf", "tIME"]) expect(contains(out.bytes, chunk)).toBe(false);
    for (const chunk of ["IHDR", "IDAT", "IEND"]) expect(contains(out.bytes, chunk)).toBe(true);
  });

  it("drops EXIF and XMP from a WebP, clears their flags and fixes the RIFF size", () => {
    const input = syntheticWebp();
    const out = stripImageMetadata(input, "image/webp");
    expect(out.orientation).toBe(3);
    for (const m of everyMarker) expect(contains(out.bytes, m)).toBe(false);
    expect(contains(out.bytes, "EXIF")).toBe(false);
    expect(contains(out.bytes, "XMP ")).toBe(false);
    const view = new DataView(out.bytes.buffer, out.bytes.byteOffset, out.bytes.byteLength);
    expect(view.getUint32(4, true)).toBe(out.bytes.length - 8);
    // VP8X flags: only alpha may stay.
    expect((out.bytes[20] ?? 0) & ~0x10).toBe(0);
  });

  it("refuses bytes that aren't the claimed type, or that it can't parse", () => {
    expect(() => stripImageMetadata(syntheticPng(), "image/jpeg")).toThrow(UnreadableImageError);
    expect(() => stripImageMetadata(new TextEncoder().encode("<svg></svg>"), "image/png")).toThrow(UnreadableImageError);
    expect(() => stripImageMetadata(syntheticJpeg().slice(0, 40), "image/jpeg")).toThrow(UnreadableImageError);
    const noEnd = syntheticPng().slice(0, -12);
    expect(() => stripImageMetadata(noEnd, "image/png")).toThrow(UnreadableImageError);
    const textFirst = new Uint8Array([...syntheticPng().slice(0, 8), ...pngChunk("tEXt", new Uint8Array(1))]);
    expect(() => stripImageMetadata(textFirst, "image/png")).toThrow(UnreadableImageError);
  });

  it("refuses an animated WebP", () => {
    const anim = syntheticWebp();
    const copy = new Uint8Array(anim);
    // Rename the VP8 chunk to ANIM.
    copy.set(new TextEncoder().encode("ANIM"), 30);
    expect(() => stripImageMetadata(copy, "image/webp")).toThrow(UnreadableImageError);
  });
});

describe("helpers", () => {
  it("sniffs the three accepted types by signature only", () => {
    expect(sniffImageType(syntheticPng())).toBe("image/png");
    expect(sniffImageType(syntheticJpeg())).toBe("image/jpeg");
    expect(sniffImageType(syntheticWebp())).toBe("image/webp");
    expect(sniffImageType(new Uint8Array([0x47, 0x49, 0x46, 0x38]))).toBeNull();
  });

  it("reads the orientation from big- and little-endian EXIF, and defaults to upright", () => {
    expect(exifOrientation(exifTiff(8))).toBe(8);
    expect(exifOrientation(exifTiff(5, true))).toBe(5);
    expect(exifOrientation(exifTiff(42))).toBe(1);
    expect(exifOrientation(new Uint8Array(4))).toBe(1);
  });
});
