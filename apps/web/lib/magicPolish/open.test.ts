import { beforeEach, describe, expect, it, vi } from "vitest";

// SS-84: Magic Polish is open on a page only at AI level Full while the
// helper is switched on for the book's family; any refusal is closed.
// Synthetic data only.

const getAiLevelForPage = vi.fn();
const aiHelperOpenFor = vi.fn();
vi.mock("@storybook-studio/db/access", async (original) => ({
  ...(await original<typeof import("@storybook-studio/db/access")>()),
  getAiLevelForPage: (...args: unknown[]) => getAiLevelForPage(...args),
}));
vi.mock("@/lib/ai/server", () => ({ aiHelperOpenFor: (...args: unknown[]) => aiHelperOpenFor(...args) }));

const { AccessDeniedError, InvalidInputError } = await import("@storybook-studio/db/access");
const { magicPolishOpen, magicPolishProvider, openPictureHelpers, pagePicturesOpen } = await import("./open");

const ctx = { db: { synthetic: true }, actor: { kind: "child", childProfileId: "child-a", familyId: "fam-a", parentUserId: "parent-a" } } as never;
const level = (aiLevel: string) => ({ aiLevel, scope: { familyId: "fam-a", bookId: "book-a", childProfileId: "child-a" } });

beforeEach(() => {
  getAiLevelForPage.mockReset();
  aiHelperOpenFor.mockReset().mockResolvedValue(true);
});

describe("magicPolishOpen", () => {
  it("is open at Full while the helper is switched on for the page's family", async () => {
    getAiLevelForPage.mockResolvedValue(level("full"));
    expect(await magicPolishOpen(ctx, "page-1")).toBe(true);
    expect(getAiLevelForPage).toHaveBeenCalledWith(ctx, { pageId: "page-1" });
    expect(aiHelperOpenFor).toHaveBeenCalledWith("magic_polish", magicPolishProvider, "fam-a");
    expect(magicPolishProvider).toBe("openai");
  });

  it("is closed below Full, without asking about the helper", async () => {
    for (const aiLevel of ["off", "light"]) {
      getAiLevelForPage.mockResolvedValue(level(aiLevel));
      expect(await magicPolishOpen(ctx, "page-1")).toBe(false);
    }
    expect(aiHelperOpenFor).not.toHaveBeenCalled();
  });

  it("is closed while the helper is switched off", async () => {
    getAiLevelForPage.mockResolvedValue(level("full"));
    aiHelperOpenFor.mockResolvedValue(false);
    expect(await magicPolishOpen(ctx, "page-1")).toBe(false);
  });

  it("is closed for another family's page, without consent, or a bad page ID", async () => {
    for (const error of [new AccessDeniedError("outside_family"), new AccessDeniedError("consent_required"), new InvalidInputError("pageId")]) {
      getAiLevelForPage.mockRejectedValueOnce(error);
      expect(await magicPolishOpen(ctx, "page-x")).toBe(false);
    }
    expect(aiHelperOpenFor).not.toHaveBeenCalled();
  });

  it("lets an unexpected failure through rather than opening", async () => {
    getAiLevelForPage.mockRejectedValue(new Error("db down"));
    await expect(magicPolishOpen(ctx, "page-1")).rejects.toThrow("db down");
  });
});

describe("pagePicturesOpen and openPictureHelpers (SS-237)", () => {
  it("page pictures follow their own flag, at Full only", async () => {
    getAiLevelForPage.mockResolvedValue(level("full"));
    aiHelperOpenFor.mockImplementation(async (feature: string) => feature === "page_picture");
    expect(await pagePicturesOpen(ctx, "page-1")).toBe(true);
    expect(await magicPolishOpen(ctx, "page-1")).toBe(false);
    getAiLevelForPage.mockResolvedValue(level("light"));
    expect(await pagePicturesOpen(ctx, "page-1")).toBe(false);
  });

  it("checks both from one read of the page's level, and a refusal opens neither", async () => {
    getAiLevelForPage.mockResolvedValue(level("full"));
    expect([...(await openPictureHelpers(ctx, "page-1", ["magic_polish", "page_picture"]))]).toEqual(["magic_polish", "page_picture"]);
    expect(getAiLevelForPage).toHaveBeenCalledTimes(1);
    getAiLevelForPage.mockRejectedValue(new AccessDeniedError("consent_required"));
    expect((await openPictureHelpers(ctx, "page-1", ["magic_polish", "page_picture"])).size).toBe(0);
  });
});
