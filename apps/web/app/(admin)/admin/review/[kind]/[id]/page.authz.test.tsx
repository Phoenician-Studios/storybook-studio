import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

// Route authorization test for /admin/review/[kind]/[id] (SS-110): one queue
// item, its text and page on demand (audited in the data-access layer) and
// the decision forms. Only a staff session; another family's or a missing
// item is a 404, like everything else. The data-access rules are tested in
// packages/db/test/access/staffReview.authz.test.ts. Synthetic data only.

const currentStaff = vi.fn();
const listReviewQueue = vi.fn();
const viewReviewText = vi.fn();
const viewReviewPage = vi.fn();
const issueReviewPictureUrl = vi.fn();
const db = { synthetic: true };
const media = { bucket: { synthetic: true }, signingSecret: undefined };
vi.mock("@/lib/staff/session", () => ({ currentStaff: () => currentStaff() }));
vi.mock("@/lib/staff/actions", () => ({ decideReviewAction: async () => undefined }));
vi.mock("@/lib/bindings", () => ({ getBindings: async () => ({ db, media, appEnv: "local" }) }));
vi.mock("@storybook-studio/db/access", async (original) => ({
  ...(await original<typeof import("@storybook-studio/db/access")>()),
  listReviewQueue: (...args: unknown[]) => listReviewQueue(...args),
  viewReviewText: (...args: unknown[]) => viewReviewText(...args),
  viewReviewPage: (...args: unknown[]) => viewReviewPage(...args),
  issueReviewPictureUrl: (...args: unknown[]) => issueReviewPictureUrl(...args),
}));

class NotFound extends Error {}
vi.mock("next/navigation", () => ({
  notFound: () => {
    throw new NotFound("not found");
  },
}));

const { AccessDeniedError, InvalidInputError } = await import("@storybook-studio/db/access");
const { default: Page } = await import("./page");

const staff = { kind: "admin", staffId: "staff-1" } as const;
const props = (kind: string, id: string, q: Record<string, string> = {}) => ({ params: Promise.resolve({ kind, id }), searchParams: Promise.resolve(q) });
const flag = {
  flagId: "flag-1",
  bookId: "book-a",
  source: "text_filter",
  category: "grooming",
  field: "page_text",
  pagePosition: 0,
  flaggedAt: new Date(0),
  decision: null,
  escalatedByMe: false,
  changedSinceDecision: false,
  keptForPrivatePrint: false,
  legalHold: false,
};

beforeEach(() => {
  for (const f of [currentStaff, listReviewQueue, viewReviewText, viewReviewPage, issueReviewPictureUrl]) f.mockReset();
  listReviewQueue.mockResolvedValue({ flags: [flag], heldBooks: [{ bookId: "book-b", hold: "blocked", heldSince: new Date(0), legalHold: false, twoReviewers: false, heldByMe: false, awaitingEscalation: false }], printJobs: [] });
});

describe("/admin/review/[kind]/[id]", () => {
  it("allowed: shows the flag's IDs-only summary and loads no text until asked", async () => {
    currentStaff.mockResolvedValue(staff);
    const html = renderToStaticMarkup(await Page(props("flag", "flag-1")));
    expect(html).toContain("Grooming");
    expect(viewReviewText).not.toHaveBeenCalled();
    expect(viewReviewPage).not.toHaveBeenCalled();
    // A child-safety flag is never sent back to the family as a change request.
    expect(html).toContain("Escalate");
    expect(html).not.toContain("Request a change");
  });

  it("allowed: the text and the page on demand, as the session's staff member", async () => {
    currentStaff.mockResolvedValue(staff);
    viewReviewText.mockResolvedValue([{ field: "page_text", pageId: "page-1", pagePosition: 0, text: "Synthetic story words", revision: 1234 }]);
    const withText = renderToStaticMarkup(await Page(props("flag", "flag-1", { show: "text" })));
    expect(withText).toContain("Synthetic story words");
    // With the words on screen, approve carries their revision.
    expect(withText).toContain('name="revision" value="1234"');
    expect(viewReviewText).toHaveBeenCalledWith({ db, actor: staff }, { kind: "flag", flagId: "flag-1" });

    viewReviewPage.mockResolvedValue({
      pageId: "page-1",
      position: 0,
      layout: "picture_top",
      text: "Synthetic page",
      drawingAssetId: "asset-1",
      shownAssetId: "asset-ai",
      shownIsAiVersion: true,
      writerAgeBand: "5-8",
    });
    const html = renderToStaticMarkup(await Page(props("flag", "flag-1", { show: "page" })));
    expect(html).toContain("writer aged 5-8");
    // The picture the book shows first (an AI version here), then the child's original.
    expect(html).toContain("show=picture&amp;assetId=asset-ai");
    expect(html).toContain("an AI version");
    expect(html).toContain("show=picture&amp;assetId=asset-1");

    issueReviewPictureUrl.mockResolvedValue({ url: "/media/synthetic-token", expiresAt: new Date(0) });
    expect(renderToStaticMarkup(await Page(props("flag", "flag-1", { show: "picture", assetId: "asset-1" })))).toContain("/media/synthetic-token");
    expect(issueReviewPictureUrl).toHaveBeenCalledWith({ db, actor: staff }, media, { kind: "flag", flagId: "flag-1" }, "asset-1");
  });

  it("approving a text flag needs the words on screen first", async () => {
    currentStaff.mockResolvedValue(staff);
    listReviewQueue.mockResolvedValue({ flags: [{ ...flag, category: "profanity" }], heldBooks: [], printJobs: [] });
    const html = renderToStaticMarkup(await Page(props("flag", "flag-1")));
    expect(html).toContain("Show the text first");
    expect(html).not.toContain('name="decision" value="approve"');
    expect(html).toContain('name="decision" value="request_change"');
  });

  it("allowed: a held book offers block, and approve once its text is on screen, carrying every field's revision", async () => {
    currentStaff.mockResolvedValue(staff);
    let html = renderToStaticMarkup(await Page(props("book", "book-b")));
    expect(html).toContain("Blocked by a reviewer");
    expect(html).toContain('name="decision" value="block"');
    expect(html).not.toContain('name="decision" value="approve"');
    expect(html).toContain("Show the text first");
    expect(html).not.toContain('value="escalate"');

    viewReviewText.mockResolvedValue([
      { field: "book_title", pageId: null, pagePosition: null, text: "Synthetic title", revision: 0 },
      { field: "page_text", pageId: "page-1", pagePosition: 0, text: "Synthetic words", revision: 42 },
    ]);
    html = renderToStaticMarkup(await Page(props("book", "book-b", { show: "text" })));
    expect(html).toContain('name="decision" value="approve"');
    expect(html).toContain('name="revisions" value="{&quot;book_title:&quot;:0,&quot;page_text:page-1&quot;:42}"');
  });

  it("print QA: a book in the queue only for a failed preflight can be blocked (Codex, PR #45)", async () => {
    currentStaff.mockResolvedValue(staff);
    listReviewQueue.mockResolvedValue({
      flags: [],
      heldBooks: [],
      printJobs: [{ printJobId: "job-1", bookId: "book-p", status: "preflight_failed", reason: "preflight_failed", queuedAt: new Date(0) }],
    });
    const html = renderToStaticMarkup(await Page(props("book", "book-p")));
    expect(html).toContain("Print file failed its checks");
    expect(html).toContain('name="decision" value="block"');
    expect(html).not.toContain('name="decision" value="approve"');
    expect(html).not.toContain("isn’t waiting for a decision");
  });

  it("a child-safety hold: escalate first when the job set it, and no approve for whoever set it", async () => {
    currentStaff.mockResolvedValue(staff);
    const base = { bookId: "book-b", heldSince: new Date(0), legalHold: false, twoReviewers: true };
    listReviewQueue.mockResolvedValue({ flags: [], heldBooks: [{ ...base, hold: "needs_review", heldByMe: false, awaitingEscalation: true }], printJobs: [] });
    let html = renderToStaticMarkup(await Page(props("book", "book-b")));
    expect(html).toContain('name="decision" value="escalate"');
    expect(html).not.toContain('name="decision" value="approve"');
    expect(html).toContain("escalate first");

    listReviewQueue.mockResolvedValue({ flags: [], heldBooks: [{ ...base, hold: "blocked", heldByMe: true, awaitingEscalation: false }], printJobs: [] });
    html = renderToStaticMarkup(await Page(props("book", "book-b")));
    expect(html).not.toContain('name="decision" value="approve"');
    expect(html).toContain("a second reviewer must lift it");

    listReviewQueue.mockResolvedValue({ flags: [], heldBooks: [{ ...base, hold: "blocked", heldByMe: false, awaitingEscalation: false }], printJobs: [] });
    viewReviewText.mockResolvedValue([{ field: "book_title", pageId: null, pagePosition: null, text: "Synthetic title", revision: 0 }]);
    html = renderToStaticMarkup(await Page(props("book", "book-b", { show: "text" })));
    expect(html).toContain('name="decision" value="approve"');
  });

  it("denied: no staff session is a 404 before anything loads", async () => {
    currentStaff.mockResolvedValue(null);
    await expect(Page(props("flag", "flag-1", { show: "text" }))).rejects.toBeInstanceOf(NotFound);
    expect(listReviewQueue).not.toHaveBeenCalled();
    expect(viewReviewText).not.toHaveBeenCalled();
  });

  it("cross-family: another family's or a missing item (a policy denial) is a 404; a bad kind or ID too", async () => {
    currentStaff.mockResolvedValue(staff);
    viewReviewText.mockRejectedValue(new AccessDeniedError("not_found"));
    await expect(Page(props("flag", "flag-other", { show: "text" }))).rejects.toBeInstanceOf(NotFound);
    await expect(Page(props("page", "x"))).rejects.toBeInstanceOf(NotFound);
    await expect(Page(props("flag", "x".repeat(65)))).rejects.toBeInstanceOf(NotFound);
  });

  it("a page or picture from another book is a plain message, not a crash", async () => {
    currentStaff.mockResolvedValue(staff);
    viewReviewPage.mockRejectedValue(new InvalidInputError("pageId"));
    expect(renderToStaticMarkup(await Page(props("book", "book-b", { show: "page", pageId: "page-x" })))).toContain("isn’t part of this book");
  });
});
