import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

// Route authorization test for /share/[token] (SS-103), which has no session:
// the link's secret is the only way in, and it opens one shared copy. Every
// link that doesn't work is the same "not found". The rules behind it are
// tested in packages/db/test/access/shareLinks.authz.test.ts. Synthetic data only.

const openShareLink = vi.fn();
const readSharedBook = vi.fn();
const shareLinksOpenFor = vi.fn();
const sharedPictureOptions = vi.fn();
const db = { synthetic: true };
const media = { bucket: {} };
vi.mock("@/lib/bindings", () => ({ getBindings: async () => ({ db, media }) }));
vi.mock("@/lib/share/open", () => ({ shareLinksOpenFor: (id: string) => shareLinksOpenFor(id) }));
vi.mock("@/lib/moderation/server", () => ({ sharedPictureOptions: (id: string) => sharedPictureOptions(id) }));
vi.mock("@storybook-studio/db/access", async (original) => ({
  ...(await original<typeof import("@storybook-studio/db/access")>()),
  openShareLink: (...args: unknown[]) => openShareLink(...args),
  readSharedBook: (...args: unknown[]) => readSharedBook(...args),
}));
// A session is never asked for: asking would fail the test.
vi.mock("@/lib/auth", () => {
  throw new Error("The shared page must not read a session");
});
const userAgent = "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1";
vi.mock("next/headers", () => ({ headers: async () => new Headers({ "user-agent": userAgent, "x-forwarded-for": "192.0.2.7", "cf-connecting-ip": "192.0.2.7", referer: "https://example.test/" }) }));
class NotFound extends Error {}
vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: () => undefined }),
  notFound: () => {
    throw new NotFound();
  },
}));

const { AccessDeniedError } = await import("@storybook-studio/db/access");
const { default: Page, metadata } = await import("./page");
const { metadata: layoutMetadata } = await import("../../layout");
const { default: SharedNotFound } = await import("./not-found");

const secret = "S".repeat(43);
const visitor = { kind: "visitor", shareLinkId: "link-1" } as const;
const show = async (token = secret) => renderToStaticMarkup(await Page({ params: Promise.resolve({ token }) }));

beforeEach(() => {
  openShareLink.mockReset().mockResolvedValue({ actor: visitor, familyId: "fam-a" });
  shareLinksOpenFor.mockReset().mockResolvedValue(true);
  sharedPictureOptions.mockReset().mockResolvedValue({ picturesMustPass: true });
  readSharedBook.mockReset().mockResolvedValue({
    title: "Synthetic Book A",
    creditLine: "Story and art by Kid A",
    pages: [{ layout: "picture_top", text: "Synthetic page text", pictureUrl: "/media/synthetic", ai: true }],
    originalArt: [],
    picturesExpireAt: new Date(Date.now() + 300_000),
  });
});

describe("/share/[token]", () => {
  it("allowed: whoever holds the link sees the title, the credits and the pages, view-only", async () => {
    const html = await show();
    expect(openShareLink).toHaveBeenCalledWith(db, secret);
    expect(readSharedBook).toHaveBeenCalledWith({ db, actor: visitor }, media, { device: "phone", browser: "safari", refresh: false }, { picturesMustPass: true });
    for (const text of ["Synthetic Book A", "Story and art by Kid A", "Synthetic page text", 'src="/media/synthetic"', "AI helper"]) expect(html).toContain(text);
    // Nothing to change, send or follow, and nothing that names the family or repeats the link.
    expect(html).not.toMatch(/<form|<textarea|<a |Hear page|fam-a|link-1/);
    expect(html).not.toContain(secret);
    // The keepsake pages are placeholders on screen, so they are left out.
    expect(html).not.toMatch(/About the Author|Copyright|fills in/);
  });

  it("is never indexed, and its page title says nothing about the book", () => {
    expect(layoutMetadata.robots).toMatchObject({ index: false, follow: false });
    expect(JSON.stringify(metadata)).not.toContain("Synthetic");
  });

  it("denied: an unknown, expired or turned-off link, without reading a book", async () => {
    openShareLink.mockResolvedValue(null);
    await expect(show("made-up")).rejects.toBeInstanceOf(NotFound);
    expect(readSharedBook).not.toHaveBeenCalled();
    expect(shareLinksOpenFor).not.toHaveBeenCalled();
  });

  it("denied: the feature switched off for the link's family", async () => {
    shareLinksOpenFor.mockResolvedValue(false);
    await expect(show()).rejects.toBeInstanceOf(NotFound);
    expect(shareLinksOpenFor).toHaveBeenCalledWith("fam-a");
    expect(readSharedBook).not.toHaveBeenCalled();
  });

  it("denied: a book that changed or is held, and a link turned off (or another family's) in between", async () => {
    readSharedBook.mockResolvedValue(null);
    await expect(show()).rejects.toBeInstanceOf(NotFound);
    for (const reason of ["share_link_revoked", "outside_family"] as const) {
      readSharedBook.mockRejectedValue(new AccessDeniedError(reason));
      await expect(show()).rejects.toBeInstanceOf(NotFound);
    }
  });

  it("says the same thing for every link that doesn't work", () => {
    expect(renderToStaticMarkup(SharedNotFound())).toContain("This link doesn’t work");
  });
});
