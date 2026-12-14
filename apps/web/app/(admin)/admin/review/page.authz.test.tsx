import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

// Route authorization test for /admin/review (SS-110), the staff review
// queue. Only a staff session sees it; everyone else gets a 404 before any
// data is loaded. The data-access rules (parents, children, other families
// and jobs denied) are tested against a local D1 in
// packages/db/test/access/staffReview.authz.test.ts. Synthetic data only.

const currentStaff = vi.fn();
const listReviewQueue = vi.fn();
const db = { synthetic: true };
vi.mock("@/lib/staff/session", () => ({ currentStaff: () => currentStaff() }));
vi.mock("@/lib/bindings", () => ({ getBindings: async () => ({ db, appEnv: "local" }) }));
vi.mock("@storybook-studio/db/access", async (original) => ({
  ...(await original<typeof import("@storybook-studio/db/access")>()),
  listReviewQueue: (...args: unknown[]) => listReviewQueue(...args),
}));

class NotFound extends Error {}
vi.mock("next/navigation", () => ({
  notFound: () => {
    throw new NotFound("not found");
  },
}));

const { AccessDeniedError } = await import("@storybook-studio/db/access");
const { default: Page } = await import("./page");

const staff = { kind: "admin", staffId: "staff-1" } as const;
const props = (p: { decided?: string; error?: string } = {}) => ({ searchParams: Promise.resolve(p) });
const queue = {
  flags: [
    {
      flagId: "flag-1",
      bookId: "book-a",
      source: "text_filter",
      category: "personal_info",
      field: "page_text",
      pagePosition: 0,
      flaggedAt: new Date(0),
      decision: "escalated",
      escalatedByMe: true,
      changedSinceDecision: false,
      keptForPrivatePrint: false,
      legalHold: false,
    },
  ],
  heldBooks: [{ bookId: "book-b", hold: "needs_review", heldSince: new Date(0), legalHold: true, twoReviewers: true, heldByMe: false, awaitingEscalation: true }],
  printJobs: [{ printJobId: "job-1", bookId: "book-c", status: "preflight_failed", reason: "preflight_failed", queuedAt: new Date(0) }],
};

beforeEach(() => {
  currentStaff.mockReset();
  listReviewQueue.mockReset();
  listReviewQueue.mockResolvedValue(queue);
});

describe("/admin/review", () => {
  it("allowed: lists flags, held books and flagged print orders as the session's staff member, with links to each item", async () => {
    currentStaff.mockResolvedValue(staff);
    const html = renderToStaticMarkup(await Page(props()));
    expect(listReviewQueue).toHaveBeenCalledWith({ db, actor: staff });
    expect(html).toContain("Personal information");
    expect(html).toContain("someone else must close it");
    expect(html).toContain("/admin/review/flag/flag-1");
    expect(html).toContain("/admin/review/book/book-b");
    expect(html).toContain("Family on legal hold");
    expect(html).toContain("Two reviewers needed · escalate first");
    expect(html).toContain("Print file failed its checks");
  });

  it("denied: no staff session (unauthenticated, a parent, a child) is a 404, and nothing is loaded", async () => {
    currentStaff.mockResolvedValue(null);
    await expect(Page(props())).rejects.toBeInstanceOf(NotFound);
    expect(listReviewQueue).not.toHaveBeenCalled();
  });

  it("cross-family: the page never names a family; a policy denial is not swallowed", async () => {
    currentStaff.mockResolvedValue(staff);
    const html = renderToStaticMarkup(await Page(props()));
    expect(html).not.toContain("fam-");
    listReviewQueue.mockRejectedValue(new AccessDeniedError("staff_not_allowed"));
    await expect(Page(props())).rejects.toBeInstanceOf(AccessDeniedError);
  });

  it("shows a refusal by its safe label only", async () => {
    currentStaff.mockResolvedValue(staff);
    const html = renderToStaticMarkup(await Page(props({ error: "<script>" })));
    expect(html).toContain("That didn’t work");
    expect(html).not.toContain("<script>");
  });
});
