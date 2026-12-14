import { beforeEach, describe, expect, it, vi } from "vitest";

// Authorization test for the review decision server action (SS-110). The
// staff actor always comes from the staff session (currentStaff); the form
// names only the item, the decision and a reason code. The data-access layer
// refuses parents, children, other families and jobs (tested against a local
// D1 in packages/db/test/access/staffReview.authz.test.ts). A resolution
// records the time-to-resolve metric with no IDs. Synthetic data only.

const currentStaff = vi.fn();
const getBindings = vi.fn();
const decideReviewItem = vi.fn();
const recordReviewMetric = vi.fn();
const log = vi.fn();
vi.mock("./session", () => ({ currentStaff: () => currentStaff() }));
vi.mock("@/lib/bindings", () => ({ getBindings: () => getBindings() }));
vi.mock("@/lib/log", () => ({ serverLog: { log: (...args: unknown[]) => log(...args) }, errorName: (e: unknown) => (e instanceof Error ? e.name : "unknown") }));
vi.mock("@storybook-studio/observability", async (original) => ({
  ...(await original<typeof import("@storybook-studio/observability")>()),
  recordReviewMetric: (...args: unknown[]) => recordReviewMetric(...args),
}));
vi.mock("@storybook-studio/db/access", async (original) => ({
  ...(await original<typeof import("@storybook-studio/db/access")>()),
  decideReviewItem: (...args: unknown[]) => decideReviewItem(...args),
}));

class Redirected extends Error {
  constructor(readonly to: string) {
    super(`redirect ${to}`);
  }
}
class NotFound extends Error {}
vi.mock("next/navigation", () => ({
  redirect: (to: string) => {
    throw new Redirected(to);
  },
  notFound: () => {
    throw new NotFound("not found");
  },
}));

const { AccessDeniedError, ReviewNotAllowedError } = await import("@storybook-studio/db/access");
const { reviewMetricSources, reviewMetricCategories } = await import("@storybook-studio/observability");
const { moderationFields } = await import("@storybook-studio/db/access");
const { decideReviewAction } = await import("./actions");

const staff = { kind: "admin", staffId: "staff-1" } as const;
const db = { synthetic: true };
const safetyMetrics = { writeDataPoint: () => undefined };

function form(fields: Record<string, string>): FormData {
  const data = new FormData();
  for (const [key, value] of Object.entries(fields)) data.set(key, value);
  return data;
}
const approveFlag = { kind: "flag", id: "flag-1", decision: "approve", reasonCode: "no_issue_found", revision: "1234" };

beforeEach(() => {
  for (const f of [currentStaff, getBindings, decideReviewItem, recordReviewMetric, log]) f.mockReset();
  getBindings.mockResolvedValue({ db, safetyMetrics, appEnv: "local" });
  decideReviewItem.mockResolvedValue({ resolved: { item: "flag", source: "text_filter", category: "personal_info", decision: "approve", msToResolve: 1234.4 } });
});

describe("decideReviewAction", () => {
  it("allowed: decides as the session's staff member, records the metric with no IDs and goes back to the queue", async () => {
    currentStaff.mockResolvedValue(staff);
    await expect(decideReviewAction(form({ ...approveFlag, staffId: "staff-9" }))).rejects.toEqual(new Redirected("/admin/review?decided=1"));
    expect(decideReviewItem).toHaveBeenCalledWith({ db, actor: staff }, { kind: "flag", flagId: "flag-1", decision: "approve", reasonCode: "no_issue_found", revision: 1234 });
    expect(recordReviewMetric).toHaveBeenCalledWith(
      safetyMetrics,
      "local",
      { item: "flag", source: "text_filter", category: "personal_info", decision: "approve", msToResolve: 1234 },
      expect.anything(),
    );
    expect(log).toHaveBeenCalledWith("info", "review.decided", { kind: "flag", decision: "approve" });
  });

  it("allowed: a book hold cleared reports category none; a decision that keeps the item open records no metric", async () => {
    currentStaff.mockResolvedValue(staff);
    decideReviewItem.mockResolvedValue({ resolved: { item: "book_hold", source: "needs_review", category: null, decision: "approve", msToResolve: 5 } });
    const revisions = JSON.stringify({ "book_title:": 0, "page_text:page-1": 42 });
    await expect(decideReviewAction(form({ kind: "book", id: "book-a", decision: "approve", reasonCode: "no_issue_found", revisions }))).rejects.toBeInstanceOf(
      Redirected,
    );
    expect(decideReviewItem).toHaveBeenCalledWith(
      { db, actor: staff },
      { kind: "book", bookId: "book-a", decision: "approve", reasonCode: "no_issue_found", revisions: { "book_title:": 0, "page_text:page-1": 42 } },
    );
    expect(recordReviewMetric.mock.calls[0]?.[2]).toMatchObject({ category: "none", source: "needs_review" });

    recordReviewMetric.mockReset();
    decideReviewItem.mockResolvedValue({ resolved: null });
    await expect(decideReviewAction(form({ kind: "flag", id: "flag-1", decision: "escalate", reasonCode: "second_opinion" }))).rejects.toEqual(
      new Redirected("/admin/review/flag/flag-1?decided=1"),
    );
    expect(recordReviewMetric).not.toHaveBeenCalled();
  });

  it("denied: no staff session (unauthenticated, a parent, a child) is a 404 and decides nothing", async () => {
    currentStaff.mockResolvedValue(null);
    await expect(decideReviewAction(form(approveFlag))).rejects.toBeInstanceOf(NotFound);
    expect(decideReviewItem).not.toHaveBeenCalled();
  });

  it("cross-family: a policy denial (another family's or a missing item) is a 404, logged with the reason only", async () => {
    currentStaff.mockResolvedValue(staff);
    decideReviewItem.mockRejectedValue(new AccessDeniedError("not_found"));
    await expect(decideReviewAction(form(approveFlag))).rejects.toBeInstanceOf(NotFound);
    expect(log).toHaveBeenCalledWith("warn", "review.decision_refused", { error: "AccessDeniedError", reason: "not_found" });
    expect(recordReviewMetric).not.toHaveBeenCalled();
  });

  it("a refused decision goes back to the item with its reason; a malformed form to the queue", async () => {
    currentStaff.mockResolvedValue(staff);
    decideReviewItem.mockRejectedValue(new ReviewNotAllowedError("second_reviewer_required"));
    await expect(decideReviewAction(form(approveFlag))).rejects.toEqual(new Redirected("/admin/review/flag/flag-1?error=second_reviewer_required"));
    await expect(decideReviewAction(form({ kind: "page", id: "x", decision: "approve", reasonCode: "no_issue_found" }))).rejects.toEqual(
      new Redirected("/admin/review?error=invalid"),
    );
    await expect(decideReviewAction(form({ ...approveFlag, revision: "-1" }))).rejects.toEqual(new Redirected("/admin/review?error=invalid"));
    for (const revisions of ["not json", JSON.stringify({ "page_text:x": -1 }), JSON.stringify(["x"])]) {
      await expect(decideReviewAction(form({ kind: "book", id: "book-a", decision: "approve", reasonCode: "no_issue_found", revisions }))).rejects.toEqual(
        new Redirected("/admin/review?error=invalid"),
      );
    }
    decideReviewItem.mockRejectedValue(new ReviewNotAllowedError("content_changed"));
    await expect(decideReviewAction(form(approveFlag))).rejects.toEqual(new Redirected("/admin/review/flag/flag-1?error=content_changed"));
  });

  it("the metric's closed sets match the database enums", async () => {
    const { moderationCategories, moderationSources, reviewHolds } = await import("@storybook-studio/db/schema");
    expect([...reviewMetricSources].sort()).toEqual([...moderationSources, ...reviewHolds].sort());
    expect([...reviewMetricCategories].sort()).toEqual([...moderationCategories, "none"].sort());
    expect(moderationFields.length).toBeGreaterThan(0);
  });
});
