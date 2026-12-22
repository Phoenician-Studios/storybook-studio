import { beforeEach, describe, expect, it, vi } from "vitest";

// Authorization test for the share-link server actions (SS-103): the actor
// comes only from the session, the feature must be on to make a link, turning
// one off always works for the family's parent, and the link never reaches a
// redirect or a log. The data-access rules are tested in packages/db.
// Synthetic data only.

const currentParent = vi.fn();
const shareLinksOpenFor = vi.fn();
const createShareLink = vi.fn();
const revokeShareLink = vi.fn();
const spendGrownUpUnlock = vi.fn();
const revalidatePath = vi.fn();
const log = vi.fn();
const db = { synthetic: true };
vi.mock("@/lib/auth", () => ({ currentParent: () => currentParent(), getParentAuth: async () => ({ auth: {}, db }) }));
vi.mock("./open", () => ({ shareLinksOpenFor: (id: string) => shareLinksOpenFor(id) }));
vi.mock("@/lib/bindings", () => ({ getBindings: async () => ({ db }) }));
vi.mock("@/lib/moderation/server", () => ({ releasePictureOptions: async () => ({ picturesMustPass: true }) }));
vi.mock("@/lib/log", () => ({ errorName: (e: Error) => e.name, serverLog: { log: (...args: unknown[]) => log(...args) } }));
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("next/cache", () => ({ revalidatePath: (path: string) => revalidatePath(path) }));
class Redirected extends Error {
  constructor(readonly to: string) {
    super(`redirect ${to}`);
  }
}
vi.mock("next/navigation", () => ({
  redirect: (to: string) => {
    throw new Redirected(to);
  },
}));
vi.mock("@storybook-studio/db/access", async (original) => ({
  ...(await original<typeof import("@storybook-studio/db/access")>()),
  createShareLink: (...args: unknown[]) => createShareLink(...args),
  revokeShareLink: (...args: unknown[]) => revokeShareLink(...args),
  spendGrownUpUnlock: (...args: unknown[]) => spendGrownUpUnlock(...args),
}));

const { AccessDeniedError, BookNeedsReviewError, NotedPicturesNotSeenError, ShareLinkLimitError, ShareLinkUnavailableError } = await import("@storybook-studio/db/access");
const { createShareLinkAction, revokeShareLinkAction } = await import("./actions");

const parentA = { kind: "parent", parentUserId: "parent-a", familyId: "fam-a", grownUpPinVerified: true } as const;
const secret = "S".repeat(43);
function form(fields: Record<string, string | string[]>): FormData {
  const data = new FormData();
  for (const [name, value] of Object.entries(fields)) for (const v of [value].flat()) data.append(name, v);
  return data;
}
const make = (fields: Record<string, string | string[]> = {}) => createShareLinkAction({ kind: "idle" }, form({ bookId: "book-a", ownWork: "yes", ...fields }));

beforeEach(() => {
  for (const mock of [currentParent, shareLinksOpenFor, createShareLink, revokeShareLink, spendGrownUpUnlock, revalidatePath, log]) mock.mockReset();
  currentParent.mockResolvedValue(parentA);
  shareLinksOpenFor.mockResolvedValue(true);
  createShareLink.mockResolvedValue({ id: "link-1", path: `/share/${secret}`, expiresAt: new Date("2026-12-29T00:00:00Z") });
  spendGrownUpUnlock.mockResolvedValue(true);
});

describe("createShareLinkAction", () => {
  it("allowed: returns the link once, spends the PIN entry first so the next link needs the PIN again, and logs nothing about it", async () => {
    // A family, a parent or a PIN flag in the form is ignored.
    const state = await make({ notedPicture: ["noted-1", "bad id!"], familyId: "fam-b", grownUpPinVerified: "true" });
    expect(state).toEqual({ kind: "made", path: `/share/${secret}`, expiresOn: "2026-12-29T00:00:00.000Z" });
    expect(createShareLink).toHaveBeenCalledWith({ db, actor: parentA }, "book-a", { picturesMustPass: true, ownWorkAttested: true, seenNotedPictures: ["noted-1"] });
    expect(spendGrownUpUnlock).toHaveBeenCalledTimes(1);
    expect(spendGrownUpUnlock.mock.invocationCallOrder[0]!).toBeLessThan(createShareLink.mock.invocationCallOrder[0]!);
    expect(revalidatePath).toHaveBeenCalledWith("/books/book-a/share");
    expect(JSON.stringify(log.mock.calls)).not.toMatch(/SSSS|book-a|link-1/);
  });

  it("denied: signed out or in kid mode, and while the feature is off", async () => {
    currentParent.mockResolvedValue(null);
    await expect(make()).rejects.toMatchObject({ to: "/sign-in" });
    currentParent.mockResolvedValue(parentA);
    shareLinksOpenFor.mockResolvedValue(false);
    expect(await make()).toEqual({ kind: "problem", reason: "unavailable" });
    expect(createShareLink).not.toHaveBeenCalled();
  });

  it("needs the box about characters and brands, and a well-formed book ID", async () => {
    expect(await make({ ownWork: "" })).toEqual({ kind: "problem", reason: "own_work" });
    expect(await make({ bookId: "../x" })).toEqual({ kind: "problem", reason: "unavailable" });
    expect(createShareLink).not.toHaveBeenCalled();
  });

  it.each([
    ["no PIN", () => new AccessDeniedError("grown_up_pin_required"), "pin"],
    ["no share_links consent", () => new AccessDeniedError("consent_required"), "consent"],
    ["another family's book", () => new AccessDeniedError("outside_family"), "unavailable"],
    ["a held book", () => new BookNeedsReviewError({ kind: "public", cleared: false, personalInfo: [], changesRequested: [], otherReview: true }), "unavailable"],
    ["a changed book", () => new ShareLinkUnavailableError(), "unavailable"],
    ["a picture not shown yet", () => new NotedPicturesNotSeenError(), "pictures"],
    ["too many links", () => new ShareLinkLimitError(), "limit"],
    ["a fault", () => new Error("synthetic"), "failed"],
  ] as const)("refused: %s", async (_why, error, reason) => {
    createShareLink.mockRejectedValue(error());
    expect(await make()).toEqual({ kind: "problem", reason });
  });

  it("refused: a PIN entry another tab already used makes no link, though this session's actor still says it is open", async () => {
    spendGrownUpUnlock.mockResolvedValueOnce(true).mockResolvedValueOnce(false);
    const states = await Promise.all([make(), make()]);
    expect(states.map((state) => state.kind)).toEqual(["made", "problem"]);
    expect(states[1]).toEqual({ kind: "problem", reason: "pin" });
    expect(createShareLink).toHaveBeenCalledTimes(1);
  });

  it("refused: no link when the PIN entry can't be spent", async () => {
    spendGrownUpUnlock.mockRejectedValue(new Error("synthetic"));
    expect(await make()).toEqual({ kind: "problem", reason: "failed" });
    expect(createShareLink).not.toHaveBeenCalled();
  });
});

describe("revokeShareLinkAction", () => {
  const off = (fields: Record<string, string> = {}) => revokeShareLinkAction(form({ bookId: "book-a", linkId: "link-1", ...fields }));

  it("allowed: the family's parent, also with the feature off", async () => {
    shareLinksOpenFor.mockResolvedValue(false);
    await expect(off()).rejects.toMatchObject({ to: "/books/book-a/share?off=1" });
    expect(revokeShareLink).toHaveBeenCalledWith({ db, actor: parentA }, "book-a", "link-1");
  });

  it("denied: signed out, another family's link, and malformed IDs", async () => {
    currentParent.mockResolvedValue(null);
    await expect(off()).rejects.toMatchObject({ to: "/sign-in" });
    currentParent.mockResolvedValue(parentA);
    await expect(off({ linkId: "../x" })).rejects.toMatchObject({ to: "/family" });
    expect(revokeShareLink).not.toHaveBeenCalled();
    revokeShareLink.mockRejectedValue(new AccessDeniedError("outside_family"));
    await expect(off()).rejects.toMatchObject({ to: "/family" });
  });

  it("says so when it couldn't be turned off", async () => {
    revokeShareLink.mockRejectedValue(new Error("synthetic"));
    await expect(off()).rejects.toMatchObject({ to: "/books/book-a/share?offError=1" });
  });
});
