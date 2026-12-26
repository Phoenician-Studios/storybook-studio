import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

// Route authorization test for /settings/privacy (SS-66), the parent privacy
// dashboard: each child's data, deleting a child and the separate-consent
// toggles, for the signed-in parent's own family only. The data-access rules
// are tested in packages/db/test/access/childData.authz.test.ts. Synthetic
// data only.

const currentParent = vi.fn();
const getGrownUpPinStatus = vi.fn();
const getConsentStatus = vi.fn();
const getChildDataOverview = vi.fn();
const listFamilyShareLinks = vi.fn();
const shareLinksOpenFor = vi.fn();
const db = { synthetic: true };
vi.mock("@/lib/auth", () => ({ currentParent: () => currentParent() }));
vi.mock("@/lib/bindings", () => ({ getBindings: async () => ({ db, appEnv: "local" }) }));
vi.mock("@/lib/share/open", () => ({ shareLinksOpenFor: (id: string) => shareLinksOpenFor(id) }));
vi.mock("@/lib/share/actions", () => ({ revokeShareLinkAction: async () => undefined }));
vi.mock("@/lib/consent/actions", () => ({ setSeparateConsentAction: async () => undefined, saveSeparateConsentAction: async () => "saved" }));
vi.mock("@/lib/privacy/actions", () => ({ deleteChildProfileAction: async () => undefined, deleteAccountAction: async () => undefined }));
vi.mock("@/lib/grownUp/actions", () => ({ unlockGrownUpAction: async () => undefined }));
vi.mock("@storybook-studio/db/access", async (original) => ({
  ...(await original<typeof import("@storybook-studio/db/access")>()),
  getGrownUpPinStatus: (...args: unknown[]) => getGrownUpPinStatus(...args),
  getConsentStatus: (...args: unknown[]) => getConsentStatus(...args),
  getChildDataOverview: (...args: unknown[]) => getChildDataOverview(...args),
  listFamilyShareLinks: (...args: unknown[]) => listFamilyShareLinks(...args),
}));

class Redirected extends Error {
  constructor(readonly to: string) {
    super(`redirect ${to}`);
  }
}
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: () => undefined }),
  redirect: (to: string) => {
    throw new Redirected(to);
  },
}));

const { AccessDeniedError } = await import("@storybook-studio/db/access");
const { default: Page } = await import("./page");

const parentA = { kind: "parent", parentUserId: "parent-a", familyId: "fam-a", grownUpPinVerified: false } as const;
const params = (p: { deleted?: string; error?: string; saved?: string; toggleError?: string; pinError?: string; accountError?: string } = {}) => ({
  searchParams: Promise.resolve(p),
});
const overview = {
  children: [
    {
      profile: { id: "child-a", familyId: "fam-a", nickname: "Kid A", ageBand: "5-8", avatar: "avatar-fox", aiLevel: "light" },
      books: [{ id: "book-a", title: "Synthetic Book", mode: "kid", status: "draft", lastEditedAt: new Date(0), pagesByChild: 3, onlyThisChild: true }],
      uploads: [{ id: "asset-1", kind: "drawing", status: "ready", createdAt: new Date(0), byteSize: 8 }],
      shareLinks: [
        { bookId: "book-a", createdAt: new Date(0), expiresAt: new Date(7 * 86_400_000), revokedAt: null },
        { bookId: "book-a", createdAt: new Date(0), expiresAt: new Date(7 * 86_400_000), revokedAt: new Date(1) },
      ],
      aiUse: {
        built: true,
        entries: [
          { bookId: "book-a", pageId: "page-a", feature: "story_coach", provider: "anthropic", model: "synthetic-model", madeBy: "child", occurredAt: new Date(0) },
          { bookId: "book-a", pageId: "page-a", feature: "magic_polish", provider: "synthetic", model: "synthetic-image-model", madeBy: "grown_up", occurredAt: new Date(0) },
          { bookId: "book-a", pageId: "page-a", feature: "word_helper", provider: "anthropic", model: "synthetic-model", madeBy: "another_child", occurredAt: new Date(0) },
        ],
      },
    },
  ],
};

beforeEach(() => {
  currentParent.mockReset();
  getGrownUpPinStatus.mockReset();
  getGrownUpPinStatus.mockResolvedValue({ isSet: true, unlocked: true });
  getConsentStatus.mockReset();
  getConsentStatus.mockResolvedValue({ vpc: { method: "local_test", noticeVersion: "n", recordedAt: new Date(0) }, granted: ["vpc", "narration"] });
  getChildDataOverview.mockReset();
  getChildDataOverview.mockResolvedValue(overview);
  shareLinksOpenFor.mockReset().mockResolvedValue(false);
  listFamilyShareLinks.mockReset().mockResolvedValue([]);
});

describe("/settings/privacy", () => {
  it("lists the private share links to each child's books (SS-103): which book and when, never the link", async () => {
    currentParent.mockResolvedValue(parentA);
    const html = renderToStaticMarkup(await Page(params()));
    expect(html).toContain("Share links");
    expect(html).toContain("Stops working");
    expect(html).toContain("Turned off");
  });

  const card = "Private share links that are on";
  it("allowed: the parent sees the family's working links, how often each was opened, and Turn off (SS-105)", async () => {
    currentParent.mockResolvedValue(parentA);
    getGrownUpPinStatus.mockResolvedValue({ isSet: true, unlocked: false });
    shareLinksOpenFor.mockResolvedValue(true);
    listFamilyShareLinks.mockResolvedValue([
      {
        id: "link-1", bookId: "book-a", bookTitle: "Synthetic Book", createdAt: new Date(0), expiresAt: new Date(7 * 86_400_000), working: true,
        views: 1, automatedViews: 0, recentViews: [{ viewedAt: new Date(60_000), device: "phone", browser: "safari", views: 1 }],
      },
    ]);
    const html = renderToStaticMarkup(await Page(params()));
    expect(listFamilyShareLinks).toHaveBeenCalledWith({ db, actor: parentA }, "fam-a");
    for (const text of [card, "Opened once", "Phone, Safari", 'href="/books/book-a/share"', 'name="linkId" value="link-1"']) expect(html).toContain(text);
  });

  it("denied: no link list for a staff view, or while the feature is off; another family's is refused", async () => {
    currentParent.mockResolvedValue(parentA);
    expect(renderToStaticMarkup(await Page(params()))).not.toContain(card);
    shareLinksOpenFor.mockResolvedValue(true);
    currentParent.mockResolvedValue({ ...parentA, staffView: { staffId: "staff-1", viewId: "view-1" } });
    expect(renderToStaticMarkup(await Page(params()))).not.toContain(card);
    expect(listFamilyShareLinks).not.toHaveBeenCalled();
    currentParent.mockResolvedValue(parentA);
    listFamilyShareLinks.mockRejectedValue(new AccessDeniedError("outside_family"));
    await expect(Page(params())).rejects.toBeInstanceOf(AccessDeniedError);
  });

  it("allowed: shows each child's profile, books, files and AI log section, and the delete form", async () => {
    currentParent.mockResolvedValue(parentA);
    const html = renderToStaticMarkup(await Page(params()));
    expect(getChildDataOverview).toHaveBeenCalledWith({ db, actor: parentA }, "fam-a");
    expect(html).toContain("Kid A");
    expect(html).toContain("Synthetic Book");
    expect(html).toContain("3 pages by Kid A");
    expect(html).toContain("Drawing");
    expect(html).toContain("AI help log");
    // The AI-use log (SS-82): which helper, who, which model, when; never content.
    expect(html).toContain("Story Coach");
    expect(html).toContain("used by Kid A");
    expect(html).toContain("Magic Polish");
    expect(html).toContain("used by a grown-up on their page");
    // A sibling's call on this child's page is never attributed to this child.
    expect(html).toContain("used by another child on their page");
    expect(html).toContain("synthetic-image-model");
    expect(html).toContain('name="childProfileId" value="child-a"');
    expect(html).toContain('name="confirmDelete"');
    // Never the PIN itself.
    expect(html).toContain("scrambled code");
  });

  it("offers the per-purpose toggles, coming back to this page (SS-62, SS-66)", async () => {
    currentParent.mockResolvedValue(parentA);
    const { separateConsentToggles } = await import("@storybook-studio/policy");
    const html = renderToStaticMarkup(await Page(params({ saved: "1" })));
    for (const toggle of separateConsentToggles) expect(html).toContain(`name="purpose" value="${toggle.purpose}"`);
    expect(html.match(/name="returnTo" value="\/settings\/privacy"/g)?.length).toBe(separateConsentToggles.length);
    expect(html.match(/aria-pressed="true"/g)?.length).toBe(1);
    expect(html).toContain("Saved.");
  });

  it("allowed: offers deleting the whole account with the password, and lists what we keep (SS-165)", async () => {
    currentParent.mockResolvedValue(parentA);
    const { accountDeletionKeeps } = await import("@storybook-studio/policy");
    const html = renderToStaticMarkup(await Page(params()));
    expect(html).toContain("Delete the whole account");
    expect(html).toContain('name="password"');
    expect(html).toContain('autoComplete="current-password"');
    expect(html).toContain('name="confirmDeleteAccount"');
    for (const k of accountDeletionKeeps) expect(html).toContain(k.keptFor.toLowerCase());
    // The form never names the family: the session does.
    expect(html).not.toContain('name="familyId"');
  });

  it("denied: without the grown-up PIN there is no account deletion form", async () => {
    currentParent.mockResolvedValue(parentA);
    getGrownUpPinStatus.mockResolvedValue({ isSet: true, unlocked: false });
    const html = renderToStaticMarkup(await Page(params()));
    expect(html).not.toContain('name="confirmDeleteAccount"');
    expect(html).toContain("Enter your grown-up PIN above to delete the account.");
  });

  it("account deletion errors: a wrong password, and a legal hold with the generic message only", async () => {
    currentParent.mockResolvedValue(parentA);
    expect(renderToStaticMarkup(await Page(params({ accountError: "wrong_password" })))).toContain("That isn’t your account password.");
    const held = renderToStaticMarkup(await Page(params({ accountError: "held" })));
    expect(held).toContain("We can’t delete this right now. Please contact us");
    expect(held).not.toMatch(/hold|report|NCMEC/i);
    expect(renderToStaticMarkup(await Page(params({ accountError: "<script>" })))).toContain("We couldn’t delete your account. Please try again.");
  });

  it("says deleted data leaves backups within 30 days", async () => {
    currentParent.mockResolvedValue(parentA);
    const html = renderToStaticMarkup(await Page(params({ deleted: "1" })));
    expect(html).toContain("Copies in our backups are removed within 30 days");
    expect(html).toContain("up to 30 days");
  });

  it("denied: without the grown-up PIN there is no delete form and the toggles are locked, but the data stays readable", async () => {
    currentParent.mockResolvedValue(parentA);
    getGrownUpPinStatus.mockResolvedValue({ isSet: true, unlocked: false });
    const html = renderToStaticMarkup(await Page(params({ pinError: "wrong_pin", error: "pin" })));
    expect(html).toContain("Enter your grown-up PIN");
    expect(html).toContain('name="next" value="/settings/privacy"');
    expect(html).not.toContain('name="confirmDelete"');
    expect(html).not.toContain('href="/settings/privacy/export"');
    expect(html).toContain("Enter your grown-up PIN first.");
    const { separateConsentToggles } = await import("@storybook-studio/policy");
    expect(html.match(/disabled=""/g)?.length).toBe(separateConsentToggles.length);
    expect(html).toContain("Kid A");
  });

  it("after a withdrawal: says when everything is deleted, and offers the download (SS-66)", async () => {
    currentParent.mockResolvedValue(parentA);
    getChildDataOverview.mockResolvedValue({ ...overview, scheduledDeletion: new Date(Date.UTC(2027, 0, 13)) });
    const html = renderToStaticMarkup(await Page(params()));
    expect(html).toContain("Everything here will be deleted on");
    expect(html).toContain('href="/consent"');
    expect(html).toContain('href="/settings/privacy/export"');
  });

  it("a deletion paused by a legal hold shows a generic message, never the reason", async () => {
    currentParent.mockResolvedValue(parentA);
    const html = renderToStaticMarkup(await Page(params({ error: "held" })));
    expect(html).toContain("We can’t delete this right now. Please contact us");
    expect(html).not.toMatch(/hold|report|NCMEC/i);
  });

  it("with no children, says no child data is held", async () => {
    currentParent.mockResolvedValue(parentA);
    getChildDataOverview.mockResolvedValue({ children: [] });
    const html = renderToStaticMarkup(await Page(params()));
    expect(html).toContain("we hold no information about a child");
  });

  it("denied: anyone without a verified session (signed out, or kid mode) goes to sign-in, without reading data", async () => {
    currentParent.mockResolvedValue(null);
    await expect(Page(params())).rejects.toEqual(new Redirected("/sign-in"));
    expect(getChildDataOverview).not.toHaveBeenCalled();
  });

  it("cross-family: reads only the session's family, and a policy denial renders nothing", async () => {
    const parentB = { ...parentA, parentUserId: "parent-b", familyId: "fam-b" };
    currentParent.mockResolvedValue(parentB);
    await Page(params());
    expect(getChildDataOverview).toHaveBeenCalledWith({ db, actor: parentB }, "fam-b");
    getChildDataOverview.mockRejectedValue(new AccessDeniedError("outside_family"));
    await expect(Page(params())).rejects.toBeInstanceOf(AccessDeniedError);
  });
});
