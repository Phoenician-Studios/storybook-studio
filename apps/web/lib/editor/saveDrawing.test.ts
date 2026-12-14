import { describe, expect, it, vi } from "vitest";
import { saveDrawingPng, type DrawingSaveSteps } from "./saveDrawing";

const png = new Blob([new Uint8Array([0x89, 0x50, 0x4e, 0x47])], { type: "image/png" });
const target = { bookId: "book-a", pageId: "page-1" };

function steps(overrides: Partial<DrawingSaveSteps> = {}): DrawingSaveSteps {
  return {
    startUpload: vi.fn(async () => ({ ok: true, assetId: "asset-1", url: "/media/token" }) as const),
    put: vi.fn(async () => true),
    setDrawing: vi.fn(async () => ({ ok: true }) as const),
    ...overrides,
  };
}

describe("saveDrawingPng", () => {
  it("uploads the PNG to the signed URL, then puts the new file on the page", async () => {
    const s = steps();
    expect(await saveDrawingPng(png, target, s)).toBe(true);
    expect(s.startUpload).toHaveBeenCalledWith({ bookId: "book-a", byteSize: png.size });
    expect(s.put).toHaveBeenCalledWith("/media/token", png);
    expect(s.setDrawing).toHaveBeenCalledWith({ pageId: "page-1", assetId: "asset-1" });
  });

  it("stops at the first refusal and never puts an unuploaded file on the page", async () => {
    const refused = steps({ startUpload: vi.fn(async () => ({ ok: false, reason: "failed" }) as const) });
    expect(await saveDrawingPng(png, target, refused)).toBe(false);
    expect(refused.put).not.toHaveBeenCalled();
    const putFailed = steps({ put: vi.fn(async () => false) });
    expect(await saveDrawingPng(png, target, putFailed)).toBe(false);
    expect(putFailed.setDrawing).not.toHaveBeenCalled();
    expect(await saveDrawingPng(png, target, steps({ setDrawing: vi.fn(async () => ({ ok: false, reason: "failed" }) as const) }))).toBe(false);
  });

  it("doesn't save an empty file", async () => {
    const s = steps();
    expect(await saveDrawingPng(new Blob([]), target, s)).toBe(false);
    expect(s.startUpload).not.toHaveBeenCalled();
  });
});
