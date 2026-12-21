import { describe, expect, it } from "vitest";
import {
  BLOCKING_DPI,
  exportPixelSize,
  IMAGE_HEADER_BYTES,
  imagePixelSize,
  pageGeometry,
  preflightBook,
  preflightChecks,
  preflightIssueCodes,
  preflightMessage,
  preflightPassedMessage,
  printSpecs,
  type PreflightStoryPage,
} from "../src";

const spec = printSpecs.hardcover_8_5x8_5;
const softcover = printSpecs.softcover_8x8;

/** A whole-page drawing exactly as the editor exports it for `trim`. */
function drawing(layout: PreflightStoryPage["layout"], trim = spec.product): PreflightStoryPage["picture"] {
  const { width, height } = exportPixelSize(trim, layout);
  return { size: { widthPx: width, heightPx: height }, placement: "page" };
}

function page(over: Partial<PreflightStoryPage> = {}): PreflightStoryPage {
  return { layout: "picture_top", text: "Synthetic words.", picture: drawing("picture_top"), ...over };
}

const book = (pages: PreflightStoryPage[]) => ({ pages });
const twelve = () => Array.from({ length: 12 }, () => page());

describe("preflightBook", () => {
  it("passes a book of whole-page drawings at 300 DPI with words on every page", () => {
    const result = preflightBook(book(twelve()), spec);
    expect(result.issues).toEqual([]);
    expect(result.passed).toEqual([...preflightChecks]);
    expect(result.approvable).toBe(true);
    expect(result.printedPages).toBe(24);
  });

  it("blocks a book with more pages than the format holds", () => {
    const result = preflightBook(book(Array.from({ length: 31 }, () => page())), spec);
    expect(result.issues).toEqual([{ check: "page_count", code: "too_many_pages", severity: "blocking", page: null }]);
    expect(result.approvable).toBe(false);
    expect(result.passed).not.toContain("page_count");
  });

  it("counts a spread as two printed pages, with its alignment blank", () => {
    // 29 single pages + 1 spread: 29 + blank + 2 + 2 keepsakes = 34 > 32.
    const pages = [...Array.from({ length: 29 }, () => page()), page({ layout: "spread", text: "", picture: drawing("spread") })];
    expect(preflightBook(book(pages), spec).issues.map((i) => i.code)).toEqual(["too_many_pages"]);
  });

  it("measures a whole-page drawing against the whole bleed box", () => {
    // Drawn for the softcover, printed on the larger hardcover: 2475 px over 8.75 in = 282 DPI.
    const pages = twelve();
    pages[2] = page({ picture: drawing("picture_top", "softcover_8x8") });
    const result = preflightBook(book(pages), spec);
    expect(result.issues).toEqual([{ check: "picture_resolution", code: "low_resolution", severity: "warning", page: 3, dpi: 282 }]);
    expect(result.approvable).toBe(true);
    // The same drawing on the softcover is exactly 300 DPI.
    const soft = preflightBook(book(Array.from({ length: 12 }, () => page({ picture: drawing("picture_top", "softcover_8x8") }))), softcover);
    expect(soft.issues).toEqual([]);
  });

  it("a whole-page drawing narrower than the page doesn't cover it, so its resolution drops", () => {
    const { width, height } = exportPixelSize(spec.product, "full_bleed");
    const pages = twelve();
    pages[0] = page({ layout: "full_bleed", text: "", picture: { size: { widthPx: Math.round(width / 3), heightPx: height }, placement: "page" } });
    const [found] = preflightBook(book(pages), spec).issues;
    expect(found).toMatchObject({ code: "very_low_resolution", severity: "blocking", page: 1, dpi: 100 });
  });

  it("measures a fitted picture (an AI version) against its picture box", () => {
    const pages = twelve();
    // A square 1024 px image covering the picture_top box (8.75 × 5.65 in): 1024 / 8.75 = 117 DPI.
    pages[4] = page({ picture: { size: { widthPx: 1024, heightPx: 1024 }, placement: "fit" } });
    // Big enough for the box: 2625 × 1695 px.
    const box = pageGeometry(spec.product, "picture_top").picture!;
    pages[5] = page({ picture: { size: { widthPx: Math.ceil(box.width * 300), heightPx: Math.ceil(box.height * 300) }, placement: "fit" } });
    const result = preflightBook(book(pages), spec);
    expect(result.issues).toEqual([{ check: "picture_resolution", code: "very_low_resolution", severity: "blocking", page: 5, dpi: 117 }]);
    expect(result.approvable).toBe(false);
  });

  it("warns between the blocking floor and 300 DPI, and blocks under it", () => {
    const box = pageGeometry(spec.product, "full_bleed").bleedBox;
    const at = (dpi: number) => page({ layout: "full_bleed", text: "", picture: { size: { widthPx: Math.round(box.width * dpi), heightPx: Math.round(box.height * dpi) }, placement: "fit" } });
    const codes = (dpi: number) => preflightBook(book([at(dpi), ...twelve().slice(1)]), spec).issues.map((i) => i.code);
    expect(codes(300)).toEqual([]);
    expect(codes(299)).toEqual(["low_resolution"]);
    expect(codes(BLOCKING_DPI)).toEqual(["low_resolution"]);
    expect(codes(BLOCKING_DPI - 1)).toEqual(["very_low_resolution"]);
  });

  it("warns when a picture's size can't be read", () => {
    const pages = twelve();
    pages[0] = page({ picture: { size: null, placement: "page" } });
    expect(preflightBook(book(pages), spec).issues).toEqual([{ check: "picture_resolution", code: "unknown_resolution", severity: "warning", page: 1 }]);
  });

  it("ignores a picture on a layout that shows none", () => {
    const pages = twelve();
    pages[0] = page({ layout: "text_only", picture: { size: { widthPx: 10, heightPx: 10 }, placement: "page" } });
    expect(preflightBook(book(pages), spec).issues).toEqual([]);
  });

  it("warns about empty story pages, but not about a page with only words or only a picture", () => {
    const pages = twelve();
    pages[0] = page({ text: "   ", picture: null });
    pages[1] = page({ layout: "text_only", text: "", picture: null });
    pages[2] = page({ text: "", picture: drawing("picture_top") });
    pages[3] = page({ layout: "text_only", picture: null });
    const result = preflightBook(book(pages), spec);
    expect(result.issues).toEqual([
      { check: "empty_pages", code: "empty_page", severity: "warning", page: 1 },
      { check: "empty_pages", code: "empty_page", severity: "warning", page: 2 },
    ]);
    expect(result.approvable).toBe(true);
  });

  it("warns when a page's words won't print because its layout is all picture", () => {
    const pages = twelve();
    pages[0] = page({ layout: "full_bleed", picture: drawing("full_bleed") });
    pages[1] = page({ layout: "full_bleed", text: "", picture: drawing("full_bleed") });
    // Words but no picture on an all-picture layout: nothing prints, so it's empty too.
    pages[2] = page({ layout: "spread", picture: null });
    const result = preflightBook(book(pages), spec);
    expect(result.issues).toEqual([
      { check: "text_edge", code: "words_not_printed", severity: "warning", page: 1 },
      { check: "text_edge", code: "words_not_printed", severity: "warning", page: 3 },
      { check: "empty_pages", code: "empty_page", severity: "warning", page: 3 },
    ]);
  });

  it("finds no text near the edge on any layout or format: text boxes sit in the safe area", () => {
    for (const s of [spec, softcover]) {
      for (const layout of ["picture_top", "text_only"] as const) {
        const pages = Array.from({ length: 12 }, () => page({ layout, picture: layout === "text_only" ? null : drawing(layout, s.product) }));
        expect(preflightBook(book(pages), s).issues).toEqual([]);
      }
    }
  });

  it("checks the front cover picture against the front of the cover sheet", () => {
    const low = preflightBook({ pages: twelve(), coverPicture: { size: { widthPx: 1024, heightPx: 1024 } } }, spec);
    expect(low.issues).toMatchObject([{ check: "picture_resolution", code: "very_low_resolution", page: "cover" }]);
    const fine = preflightBook({ pages: twelve(), coverPicture: { size: { widthPx: 4000, heightPx: 4000 } } }, spec);
    expect(fine.issues).toEqual([]);
    expect(preflightBook({ pages: twelve(), coverPicture: null }, spec).issues).toEqual([]);
  });
});

describe("preflight messages", () => {
  it("has a kid and a parent message for every code, naming the page and never empty", () => {
    for (const code of preflightIssueCodes) {
      for (const audience of ["kid", "parent"] as const) {
        const text = preflightMessage({ check: "page_count", code, severity: "warning", page: 7, dpi: 120 }, audience, spec);
        expect(text.length).toBeGreaterThan(10);
        if (code !== "too_many_pages") expect(text).toContain("Page 7");
      }
    }
    expect(preflightMessage({ check: "picture_resolution", code: "low_resolution", severity: "warning", page: "cover", dpi: 200 }, "parent", spec)).toBe(
      "Front cover: the picture is 200 DPI at its printed size (300 is best), so it may print a little soft.",
    );
    expect(preflightMessage({ check: "page_count", code: "too_many_pages", severity: "blocking", page: null }, "parent", spec)).toContain("32 at most");
  });

  it("kid messages avoid print jargon", () => {
    for (const code of preflightIssueCodes) {
      const text = preflightMessage({ check: "page_count", code, severity: "warning", page: 2, dpi: 120 }, "kid", spec);
      expect(text).not.toMatch(/DPI|trim|bleed|layout is|approv/i);
    }
  });

  it("names the format in the page-count line", () => {
    expect(preflightPassedMessage("page_count", 24, spec)).toBe("24 pages: fits the 8.5 × 8.5 in hardcover");
    for (const check of preflightChecks) expect(preflightPassedMessage(check, 24, softcover).length).toBeGreaterThan(5);
  });
});

describe("imagePixelSize", () => {
  const be32 = (n: number) => [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255];
  const pngHeader = (w: number, h: number) =>
    new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, ...be32(w), ...be32(h), 8, 6, 0, 0, 0]);

  it("reads a PNG's size from its IHDR chunk", () => {
    expect(imagePixelSize(pngHeader(2625, 2625))).toEqual({ widthPx: 2625, heightPx: 2625 });
  });

  it("reads a JPEG's size from its start-of-frame, after other segments", () => {
    const app0 = [0xff, 0xe0, 0, 6, 0x4a, 0x46, 0x49, 0x46];
    const sof0 = [0xff, 0xc0, 0, 11, 8, 0x04, 0x00, 0x03, 0x00, 3, 1, 0x22, 0];
    expect(imagePixelSize(new Uint8Array([0xff, 0xd8, ...app0, ...sof0]))).toEqual({ widthPx: 768, heightPx: 1024 });
    // A DHT segment (C4) is not a frame.
    const dht = [0xff, 0xc4, 0, 4, 0, 0];
    expect(imagePixelSize(new Uint8Array([0xff, 0xd8, ...dht, ...sof0]))).toEqual({ widthPx: 768, heightPx: 1024 });
    // OpenAI's JPEGs carry about 22 KB of provenance (APP11, C2PA) before the frame (SS-202): still within the header we read.
    const app11 = [0xff, 0xeb, 22_000 >> 8, 22_000 & 255, ...Array.from({ length: 21_998 }, () => 0)];
    const withProvenance = new Uint8Array([0xff, 0xd8, ...app0, ...app11, ...sof0, ...Array.from({ length: 100_000 }, () => 0)]);
    expect(imagePixelSize(withProvenance.subarray(0, IMAGE_HEADER_BYTES))).toEqual({ widthPx: 768, heightPx: 1024 });
    // Truncated before the frame.
    expect(imagePixelSize(new Uint8Array([0xff, 0xd8, ...app0]))).toBeNull();
  });

  it("reads WebP sizes (lossy, lossless and extended)", () => {
    const riff = (chunk: string, body: number[]) => new Uint8Array([..."RIFF"].map((c) => c.charCodeAt(0)).concat([0, 0, 0, 0], [..."WEBP" + chunk].map((c) => c.charCodeAt(0)), [0, 0, 0, 0], body, new Array(16).fill(0)));
    // VP8: frame tag (3 bytes), start code, 14-bit width and height, little-endian.
    expect(imagePixelSize(riff("VP8 ", [0, 0, 0, 0x9d, 0x01, 0x2a, 0x00, 0x04, 0x00, 0x03]))).toEqual({ widthPx: 1024, heightPx: 768 });
    // VP8L: signature 0x2f, then width-1 and height-1 in 14 bits each.
    const bits = (1024 - 1) | ((768 - 1) << 14);
    expect(imagePixelSize(riff("VP8L", [0x2f, bits & 255, (bits >> 8) & 255, (bits >> 16) & 255, (bits >>> 24) & 255]))).toEqual({ widthPx: 1024, heightPx: 768 });
    // VP8X: flags (4 bytes), then 24-bit width-1 and height-1.
    expect(imagePixelSize(riff("VP8X", [0, 0, 0, 0, 0xff, 0x03, 0x00, 0xff, 0x02, 0x00]))).toEqual({ widthPx: 1024, heightPx: 768 });
  });

  it("returns null for anything else", () => {
    expect(imagePixelSize(new Uint8Array([]))).toBeNull();
    expect(imagePixelSize(new TextEncoder().encode("%PDF-1.7 not a picture"))).toBeNull();
    expect(imagePixelSize(pngHeader(0, 10))).toBeNull();
  });
});
