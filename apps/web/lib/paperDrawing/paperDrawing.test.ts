import { describe, expect, it } from "vitest";
import { cleanUpPixels, convexHull, findSheet, minAreaRect, orient, otsuThreshold, straighten, whitenBackground } from "./cleanup";
import { decodePng, encodePng, PngError, type Rgba } from "./png";
import { allowedTransformKeys, colourBoost, createPaperDrawingProcessor, type ImagesBinding, type ImageTransform } from "./processor";

// The paper-drawing clean-up (SS-74) on synthetic pictures only: a grey
// "table", a white "sheet" turned by a known angle, and coloured squares for
// the drawing. Nothing here looks for faces.

function blank(width: number, height: number, rgb: readonly [number, number, number]): Rgba {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let i = 0; i < width * height; i++) data.set([rgb[0], rgb[1], rgb[2], 255], i * 4);
  return { width, height, data };
}

function at(image: Rgba, x: number, y: number): [number, number, number] {
  const i = (Math.round(y) * image.width + Math.round(x)) * 4;
  return [image.data[i] ?? 0, image.data[i + 1] ?? 0, image.data[i + 2] ?? 0];
}

/** A sheet `sw`×`sh` turned by `degrees` in the middle of a `w`×`h` table, with a red square at its centre. */
function photoOfSheet(w: number, h: number, sw: number, sh: number, degrees: number): Rgba {
  const image = blank(w, h, [70, 60, 55]);
  const angle = (degrees * Math.PI) / 180;
  const cos = Math.cos(angle);
  const sin = Math.sin(angle);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const dx = x - w / 2;
      const dy = y - h / 2;
      const u = dx * cos + dy * sin;
      const v = -dx * sin + dy * cos;
      if (Math.abs(u) <= sw / 2 && Math.abs(v) <= sh / 2) {
        const red = Math.abs(u) < sw / 8 && Math.abs(v) < sh / 8;
        image.data.set(red ? [210, 30, 40, 255] : [232, 230, 225, 255], (y * w + x) * 4);
      }
    }
  }
  return image;
}

describe("png", () => {
  it("round-trips RGB pixels through our writer and reader, with only IHDR, IDAT and IEND", async () => {
    const image = blank(3, 2, [10, 200, 30]);
    image.data.set([255, 0, 0, 255], 0);
    const bytes = await encodePng(image);
    const text = new TextDecoder("latin1").decode(bytes);
    expect(text).toContain("IHDR");
    expect(text).not.toMatch(/tEXt|iTXt|zTXt|eXIf|tIME|iCCP/);
    const back = await decodePng(bytes);
    expect(back.width).toBe(3);
    expect(back.height).toBe(2);
    expect([...back.data.slice(0, 4)]).toEqual([255, 0, 0, 255]);
    expect([...back.data.slice(4, 8)]).toEqual([10, 200, 30, 255]);
  });

  it("puts see-through pixels on white", async () => {
    const image = blank(1, 1, [0, 0, 0]);
    image.data[3] = 0;
    const back = await decodePng(await encodePng(image));
    expect([...back.data]).toEqual([255, 255, 255, 255]);
  });

  it("refuses what isn't a PNG it can read", async () => {
    await expect(decodePng(new Uint8Array([1, 2, 3]))).rejects.toBeInstanceOf(PngError);
  });
});

describe("orient", () => {
  // A 2×1 picture: red on the left, blue on the right.
  const pair = (): Rgba => {
    const image = blank(2, 1, [0, 0, 255]);
    image.data.set([255, 0, 0, 255], 0);
    return image;
  };

  it("leaves an upright picture alone", () => {
    const image = pair();
    expect(orient(image, 1)).toBe(image);
  });

  it("turns orientation 6 a quarter turn clockwise (a phone held upright)", () => {
    const out = orient(pair(), 6);
    expect([out.width, out.height]).toEqual([1, 2]);
    expect(at(out, 0, 0)).toEqual([255, 0, 0]);
    expect(at(out, 0, 1)).toEqual([0, 0, 255]);
  });

  it("mirrors orientation 2 and turns orientation 3 halfway", () => {
    expect(at(orient(pair(), 2), 0, 0)).toEqual([0, 0, 255]);
    expect(at(orient(pair(), 3), 0, 0)).toEqual([0, 0, 255]);
    const eight = orient(pair(), 8);
    expect([eight.width, eight.height]).toEqual([1, 2]);
    expect(at(eight, 0, 0)).toEqual([0, 0, 255]);
  });
});

describe("geometry", () => {
  it("finds Otsu's threshold between two groups", () => {
    const histogram = new Array<number>(256).fill(0);
    histogram[40] = 100;
    histogram[220] = 100;
    const t = otsuThreshold(histogram);
    expect(t).toBeGreaterThanOrEqual(40);
    expect(t).toBeLessThan(220);
  });

  it("finds the smallest rectangle around a turned square", () => {
    const angle = (10 * Math.PI) / 180;
    const corners = [
      [-50, -30],
      [50, -30],
      [50, 30],
      [-50, 30],
    ].map(([x, y]) => ({ x: 100 + x! * Math.cos(angle) - y! * Math.sin(angle), y: 100 + x! * Math.sin(angle) + y! * Math.cos(angle) }));
    const rect = minAreaRect(convexHull(corners));
    expect(rect).not.toBeNull();
    expect(rect!.angle).toBeCloseTo(angle, 3);
    expect(rect!.width).toBeCloseTo(100, 3);
    expect(rect!.height).toBeCloseTo(60, 3);
    expect(rect!.cx).toBeCloseTo(100, 3);
  });
});

describe("cleanUpPixels", () => {
  it("finds a sheet turned by 8° and straightens and crops it, keeping the drawing in the middle", () => {
    const photo = photoOfSheet(400, 300, 240, 170, 8);
    const sheet = findSheet(photo);
    expect(sheet).not.toBeNull();
    expect((sheet!.angle * 180) / Math.PI).toBeCloseTo(8, 0);
    expect(sheet!.width).toBeGreaterThan(225);
    expect(sheet!.width).toBeLessThan(255);

    const straight = straighten(photo, sheet!);
    // About the sheet's size, minus a thin edge.
    expect(straight.width).toBeGreaterThan(210);
    expect(straight.width).toBeLessThan(245);
    // No table left at the corners: it's all paper.
    for (const [x, y] of [
      [2, 2],
      [straight.width - 3, 2],
      [2, straight.height - 3],
      [straight.width - 3, straight.height - 3],
    ]) {
      expect(at(straight, x!, y!)[0]).toBeGreaterThan(200);
    }
    // The red square is still in the middle.
    expect(at(straight, straight.width / 2, straight.height / 2)).toEqual([210, 30, 40]);
  });

  it("leaves a scan (paper filling the frame) uncropped and untilted", () => {
    const scan = blank(120, 90, [235, 233, 228]);
    expect(findSheet(scan)).toBeNull();
    const out = cleanUpPixels(scan);
    expect([out.width, out.height]).toEqual([120, 90]);
  });

  it("evens out a shadow on the paper to white and keeps the drawing's colour", () => {
    const image = blank(128, 128, [240, 238, 235]);
    // A shadow over the left half, and a blue mark in the light.
    for (let y = 0; y < 128; y++) {
      for (let x = 0; x < 64; x++) image.data.set([170, 168, 165, 255], (y * 128 + x) * 4);
    }
    for (let y = 60; y < 68; y++) {
      for (let x = 90; x < 98; x++) image.data.set([30, 60, 200, 255], (y * 128 + x) * 4);
    }
    const out = whitenBackground(image);
    expect(at(out, 10, 10)).toEqual([255, 255, 255]);
    expect(at(out, 120, 120)).toEqual([255, 255, 255]);
    const mark = at(out, 93, 63);
    expect(mark[2]).toBeGreaterThan(mark[0] + 100);
  });
});

describe("createPaperDrawingProcessor (Cloudflare Images, a test double)", () => {
  function fakeImages(png: Uint8Array) {
    const calls: { transforms: ImageTransform[]; format: string; quality?: number }[] = [];
    const binding: ImagesBinding = {
      input() {
        const transforms: ImageTransform[] = [];
        const transformer = {
          transform(options: ImageTransform) {
            transforms.push(options);
            return transformer;
          },
          async output(options: { format: "image/png" | "image/jpeg"; quality?: number }) {
            calls.push({ transforms, format: options.format, quality: options.quality });
            const body = options.format === "image/png" ? png : new Uint8Array([0xff, 0xd8, 0xff, 0xd9]);
            return { response: () => new Response(body.slice()) };
          },
        };
        return transformer;
      },
    };
    return { binding, calls };
  }

  it("decodes and scales down, keeps an upright original and makes the colour-boosted clean-up, with allowed options only", async () => {
    const png = await encodePng(photoOfSheet(80, 60, 50, 36, 6));
    const { binding, calls } = fakeImages(png);
    const result = await createPaperDrawingProcessor(binding).process({ bytes: new Uint8Array([1]), contentType: "image/jpeg", orientation: 6 }, { cleanUp: true });
    expect(result.original.contentType).toBe("image/jpeg");
    expect(result.cleaned?.contentType).toBe("image/jpeg");
    expect(calls.map((c) => c.format)).toEqual(["image/png", "image/jpeg", "image/jpeg"]);
    expect(calls[0]!.transforms).toEqual([{ width: 2400, height: 2400, fit: "scale-down" }]);
    expect(calls[1]!.transforms).toEqual([]);
    expect(calls[2]!.transforms).toEqual([colourBoost]);
    // Never face cropping or the machine-learning background removal.
    for (const call of calls) {
      for (const t of call.transforms) {
        for (const key of Object.keys(t)) expect(allowedTransformKeys.has(key)).toBe(true);
        expect(JSON.stringify(t)).not.toMatch(/face|segment|gravity/);
      }
    }
  });

  it("makes only the original when clean-up is off", async () => {
    const { binding, calls } = fakeImages(await encodePng(blank(4, 4, [255, 255, 255])));
    const result = await createPaperDrawingProcessor(binding).process({ bytes: new Uint8Array([1]), contentType: "image/png", orientation: 1 }, { cleanUp: false });
    expect(result.cleaned).toBeNull();
    expect(calls).toHaveLength(2);
  });
});
