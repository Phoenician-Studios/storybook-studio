import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

// Route authorization test for /kids/home (SS-64): only a child signed in
// under this device's parent session gets here, and the profile is read
// through the policy layer as that child (a child reads only their own
// profile; tested against a local D1 in packages/db). Synthetic data only.

const currentChild = vi.fn();
const getChildProfile = vi.fn();
const listFamilyTurns = vi.fn();
const listMyChildBooks = vi.fn();
const db = { synthetic: true };
vi.mock("@/lib/auth", () => ({ currentChild: () => currentChild() }));
vi.mock("@/lib/bindings", () => ({ getBindings: async () => ({ db, appEnv: "local" }) }));
vi.mock("@storybook-studio/db/access", async (original) => ({
  ...(await original<typeof import("@storybook-studio/db/access")>()),
  getChildProfile: (...args: unknown[]) => getChildProfile(...args),
  listFamilyTurns: (...args: unknown[]) => listFamilyTurns(...args),
  listMyChildBooks: (...args: unknown[]) => listMyChildBooks(...args),
}));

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

const { AccessDeniedError } = await import("@storybook-studio/db/access");
const { default: Page } = await import("./page");

const childA = { kind: "child", childProfileId: "child-a", familyId: "fam-a", parentUserId: "parent-a" } as const;

beforeEach(() => {
  currentChild.mockReset();
  getChildProfile.mockReset();
  listFamilyTurns.mockReset();
  listFamilyTurns.mockResolvedValue([]);
  listMyChildBooks.mockReset();
  listMyChildBooks.mockResolvedValue([]);
});

describe("/kids/home", () => {
  it("allowed: greets the signed-in child, read as that child", async () => {
    currentChild.mockResolvedValue(childA);
    getChildProfile.mockResolvedValue({ id: "child-a", familyId: "fam-a", nickname: "Kid Aye", ageBand: "5-8", avatar: "avatar-fox", aiLevel: "off" });
    const html = renderToStaticMarkup(await Page());
    expect(getChildProfile).toHaveBeenCalledWith({ db, actor: childA }, "child-a");
    expect(html).toContain("Hi Kid Aye!");
    expect(html).toContain("All done");
    // No way into the parent area from here.
    expect(html).not.toMatch(/href="\/(family|settings|consent)/);
  });

  it("allowed: shows 'Your turn!' for the child's own turns only, read as that child (SS-89)", async () => {
    currentChild.mockResolvedValue(childA);
    getChildProfile.mockResolvedValue({ id: "child-a", familyId: "fam-a", nickname: "Kid Aye", ageBand: "5-8", avatar: "avatar-fox", aiLevel: "off" });
    const mine = { bookId: "book-a", title: "Synthetic Book", next: { kind: "child", childProfileId: "child-a" }, pageNumber: 6, task: "draw", passedAt: new Date(0), isMine: true };
    const theirs = { ...mine, bookId: "book-b", title: "Someone Else's Turn", next: { kind: "child", childProfileId: "child-s" }, isMine: false };
    listFamilyTurns.mockResolvedValue([mine, theirs]);
    const html = renderToStaticMarkup(await Page());
    expect(listFamilyTurns).toHaveBeenCalledWith({ db, actor: childA }, "fam-a");
    expect(html).toContain("Your turn!");
    expect(html).toContain("Draw the picture on page 6");
    expect(html).toContain('href="/books/book-a/pages/6"');
    expect(html).not.toContain("Someone Else");
  });

  it("allowed: lists the child's own books, read as that child, each opening where it should (SS-217)", async () => {
    currentChild.mockResolvedValue(childA);
    getChildProfile.mockResolvedValue({ id: "child-a", familyId: "fam-a", nickname: "Kid Aye", ageBand: "5-8", avatar: "avatar-fox", aiLevel: "off" });
    const book = { familyId: "fam-a", title: "Synthetic", mode: "kid", lastEditedAt: new Date(0), originalArtSpread: false, hero: null };
    listMyChildBooks.mockResolvedValue([
      { ...book, id: "draft", title: "", status: "draft" },
      { ...book, id: "picked", title: "", status: "draft", hero: { kind: "choice", choiceId: "dragon" } },
      { ...book, id: "typed", title: " ", status: "draft", hero: { kind: "typed", text: "Synthetic Hero" } },
      { ...book, id: "titled", title: "Synthetic Title", status: "draft", hero: { kind: "typed", text: "Hidden Hero" } },
      { ...book, id: "review", status: "review" },
      { ...book, id: "done", status: "approved" },
      { ...book, id: "grown-up", mode: "parent", status: "draft" },
    ]);
    const html = renderToStaticMarkup(await Page());
    expect(listMyChildBooks).toHaveBeenCalledWith({ db, actor: childA });
    for (const href of ["/books/draft/plan", "/books/review/flipbook", "/books/done/read", "/books/grown-up/flipbook"]) expect(html).toContain(`href="${href}"`);
    // Named by its title, else its hero (SS-218), else "My story".
    for (const name of ["My story", "A little dragon", "Synthetic Hero", "Synthetic Title"]) expect(html).toContain(`>${name}<`);
    expect(html).not.toContain("Hidden Hero");
  });

  it("denied: no signed-in child goes back to kid sign-in", async () => {
    currentChild.mockResolvedValue(null);
    await expect(Page()).rejects.toEqual(new Redirected("/kids"));
    expect(getChildProfile).not.toHaveBeenCalled();
  });

  it("cross-family: a policy refusal shows no profile, only the way out", async () => {
    currentChild.mockResolvedValue({ ...childA, familyId: "fam-b" });
    getChildProfile.mockRejectedValue(new AccessDeniedError("outside_family"));
    const html = renderToStaticMarkup(await Page());
    expect(html).not.toContain("Kid Aye");
    expect(html).toContain("All done");
  });

  it("denied: consent withdrawn mid-session never traps the device", async () => {
    currentChild.mockResolvedValue(childA);
    getChildProfile.mockRejectedValue(new AccessDeniedError("consent_required"));
    const html = renderToStaticMarkup(await Page());
    expect(html).toContain("Ask a grown-up to help");
    expect(html).toContain("All done");
  });

  it("other errors are not swallowed", async () => {
    currentChild.mockResolvedValue(childA);
    getChildProfile.mockRejectedValue(new Error("boom"));
    await expect(Page()).rejects.toThrow("boom");
  });
});
