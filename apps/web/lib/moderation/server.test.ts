import { beforeEach, describe, expect, it, vi } from "vitest";

// Image moderation wiring (SS-107): with no vendor configured (today) nothing
// is read or sent; with one, the stored image is checked as the session
// actor; a failure never throws and logs the error name only. Synthetic data.

const serverImageModerator = vi.fn();
const moderateAsset = vi.fn();
const moderateBookPictures = vi.fn();
const log = vi.fn();
const db = { synthetic: true };
const media = { bucket: { synthetic: true }, signingSecret: "synthetic" };
vi.mock("@/lib/bindings", () => ({ getBindings: async () => ({ db, media, aiSettings: { APP_ENV: "local" }, flagSettings: { APP_ENV: "local" } }) }));
vi.mock("@/lib/log", () => ({ serverLog: { log: (...args: unknown[]) => log(...args) }, errorName: (e: unknown) => (e instanceof Error ? e.name : "unknown") }));
vi.mock("@storybook-studio/ai", () => ({ serverImageModerator: (...args: unknown[]) => serverImageModerator(...args) }));
vi.mock("@storybook-studio/db/access", () => ({
  moderateAsset: (...args: unknown[]) => moderateAsset(...args),
  moderateBookPictures: (...args: unknown[]) => moderateBookPictures(...args),
}));

const { moderateStoredImage, releasePictureOptions } = await import("./server");
const childA = { kind: "child", childProfileId: "child-a", familyId: "fam-a", parentUserId: "parent-a" } as const;

beforeEach(() => {
  for (const fn of [serverImageModerator, moderateAsset, moderateBookPictures, log]) fn.mockReset();
});

describe("moderateStoredImage", () => {
  it("does nothing while no moderation vendor is configured", async () => {
    serverImageModerator.mockReturnValue(null);
    expect(await moderateStoredImage({ db, actor: childA } as never, "asset-1")).toBeNull();
    expect(moderateAsset).not.toHaveBeenCalled();
  });

  it("checks the image as the session actor when a vendor is configured", async () => {
    const moderator = { check: vi.fn() };
    serverImageModerator.mockReturnValue(moderator);
    moderateAsset.mockResolvedValue({ status: "passed" });
    expect(await moderateStoredImage({ db, actor: childA } as never, "asset-1")).toBe("passed");
    expect(moderateAsset).toHaveBeenCalledWith({ db, actor: childA }, media, moderator, "asset-1");
  });

  it("never throws: a failure leaves the image as it was and logs the error name only", async () => {
    serverImageModerator.mockReturnValue({ check: vi.fn() });
    moderateAsset.mockRejectedValue(new TypeError("synthetic"));
    expect(await moderateStoredImage({ db, actor: childA } as never, "asset-1")).toBeNull();
    expect(log).toHaveBeenCalledWith("warn", "image_moderation.check_failed", { error: "TypeError" });
  });
});

describe("releasePictureOptions (option A: pictures must pass only while moderation is on)", () => {
  const parentA = { kind: "parent", parentUserId: "parent-a", familyId: "fam-a", grownUpPinVerified: true } as const;

  it("off (no vendor, or the flag off for the family): canvas drawings go through as today, and nothing is checked", async () => {
    serverImageModerator.mockReturnValue(null);
    expect(await releasePictureOptions({ db, actor: parentA } as never, "fam-a", "book-a")).toEqual({});
    serverImageModerator.mockReturnValue({ check: vi.fn(), enabledFor: async () => false });
    expect(await releasePictureOptions({ db, actor: parentA } as never, "fam-a", "book-a")).toEqual({});
    expect(moderateBookPictures).not.toHaveBeenCalled();
  });

  it("on: checks the book's unchecked pictures first, then every picture must have passed", async () => {
    const moderator = { check: vi.fn(), enabledFor: vi.fn(async () => true) };
    serverImageModerator.mockReturnValue(moderator);
    moderateBookPictures.mockResolvedValue({ notPassed: 0 });
    expect(await releasePictureOptions({ db, actor: parentA } as never, "fam-a", "book-a")).toEqual({ picturesMustPass: true });
    expect(moderator.enabledFor).toHaveBeenCalledWith({ familyId: "fam-a" });
    expect(moderateBookPictures).toHaveBeenCalledWith({ db, actor: parentA }, media, moderator, "book-a");
  });

  it("on, and the check fails: the release is still held (fails closed)", async () => {
    serverImageModerator.mockReturnValue({ check: vi.fn(), enabledFor: async () => true });
    moderateBookPictures.mockRejectedValue(new TypeError("synthetic"));
    expect(await releasePictureOptions({ db, actor: parentA } as never, "fam-a", "book-a")).toEqual({ picturesMustPass: true });
    expect(log).toHaveBeenCalledWith("warn", "image_moderation.book_check_failed", { error: "TypeError" });
  });
});
