import type { Actor, SystemActor } from "@storybook-studio/policy";
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  AccessDeniedError,
  approveBook,
  submitBookForReview,
  BookNeedsReviewError,
  checkBookForRelease,
  decideReviewItem,
  InvalidInputError,
  issueReviewPictureUrl,
  keepForPrivatePrint,
  KeepNotAllowedError,
  listReviewQueue,
  purgeResolvedModerationFlags,
  ReviewNotAllowedError,
  revisionKey,
  staffResolver,
  updatePageText,
  viewReviewPage,
  viewReviewText,
  type AccessContext,
  type Database,
  type MediaBucket,
  type MediaContext,
  type ReviewDecisionInput,
} from "../../src/access";
import { aiVersion, asset, auditLog, book, cover, family, moderationFlag, order, orderItem, page, printJob } from "../../src/schema";
import {
  clearRefusal,
  escalateRefusal,
  flagProvenance,
  holdProvenance,
  jobReviewer,
  parentKeepCounts,
  parentKeepRefusal,
  provenanceAfterBackstop,
  provenanceAfterBlock,
  type HoldState,
} from "../../src/access/reviewRules";
import { localD1 } from "./d1";
import { expectNoText } from "./noContent";
import { actors, child, grant, ids, parent, seed } from "./seed";

// The staff review queue (SS-110), against a local D1: staff list open flags,
// held books and flagged print orders (IDs, categories and times only), read
// the flagged text and page live from the book (every view audited), and
// approve, block, request a change or escalate with a reason code (audited).
// Parents, children, other families and jobs are denied. The retention
// backstop leaves a `needs_review` hold that only a reviewer clears.
//
// Synthetic data only: 555-01xx phone numbers, made-up names.

let db: Database;
let bucket: MediaBucket;
let dispose: () => Promise<void>;
const as = (actor: Actor): AccessContext => ({ db, actor });
// SS-96: a book reaches the gate through `review`, as the real flow does: the
// parent sends it, then approves it with the grown-up PIN, checked as the hardcover.
const parentApprove = async (ctx: AccessContext, bookId: string) => {
  await submitBookForReview(ctx, bookId);
  return approveBook(ctx, bucket, bookId, "hardcover_8_5x8_5");
};

const staff1: Actor = { kind: "admin", staffId: "staff-1" };
const staff2: Actor = { kind: "admin", staffId: "staff-2" };
const retentionJob: SystemActor = { kind: "system", job: "retention" };
const parentAPin = parent(ids.parentA, ids.famA, true);
const parentCPin = parent(ids.parentC, ids.famC, true);
const childB = child(ids.childB, ids.famB, ids.parentB);

const phone = "Pip called 555-010-0199 to say hi.";
const clean = "Pip peeked out of the cave. The night was so dark.";
const day = 86_400_000;

const secret = btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32))));
const media = (): MediaContext => ({ bucket, signingSecret: secret });

const auditRows = () => db.select().from(auditLog);
const auditCount = async () => (await auditRows()).length;
const flagRow = async (id: string) => (await db.select().from(moderationFlag).where(eq(moderationFlag.id, id)))[0];
const bookRow = async (id: string) => (await db.select().from(book).where(eq(book.id, id)))[0];

async function expectDenied(run: () => Promise<unknown>, reason: string) {
  const before = await auditCount();
  const error = await run().then(
    () => null,
    (e: unknown) => e,
  );
  expect(error).toBeInstanceOf(AccessDeniedError);
  expect((error as AccessDeniedError).reason).toBe(reason);
  // The denial is audited; nothing else is written.
  expect(await auditCount()).toBe(before + 1);
}

async function expectRefused(run: () => Promise<unknown>, reason: string) {
  const error = await run().then(
    () => null,
    (e: unknown) => e,
  );
  expect(error).toBeInstanceOf(ReviewNotAllowedError);
  expect((error as ReviewNotAllowedError).reason).toBe(reason);
}

/** A text-filter flag on the child's page, as a save would write it. */
async function flagChildPage(id = "flag-1", category: "personal_info" | "grooming" | "profanity" | "self_harm" = "personal_info", createdAt = new Date(Date.now() - 1000)) {
  await db.insert(moderationFlag).values({
    id,
    familyId: ids.famA,
    bookId: ids.bookA,
    pageId: ids.childPage,
    source: "text_filter",
    category,
    field: "page_text",
    createdAt,
  });
}

/** Approve a text flag for the field revision the reviewer read (0: the seed's text, never recorded as changed). */
const approve = (flagId = "flag-1", revision = 0): ReviewDecisionInput => ({ kind: "flag", flagId, decision: "approve", reasonCode: "no_issue_found", revision });
/** The book's current text revisions, as a reviewer who read them passes them (read straight from the test database). */
async function revs(bookId: string): Promise<Record<string, number>> {
  const at = (d: Date | null | undefined) => d?.getTime() ?? 0;
  const [b] = await db.select().from(book).where(eq(book.id, bookId));
  const [c] = await db.select().from(cover).where(eq(cover.bookId, bookId));
  const pages = await db.select().from(page).where(eq(page.bookId, bookId));
  return {
    "book_title:": at(b?.titleUpdatedAt),
    ...(c ? { "cover_title:": at(c.titleUpdatedAt), "back_blurb:": at(c.backBlurbUpdatedAt), "dedication:": at(c.dedicationUpdatedAt) } : {}),
    ...Object.fromEntries(pages.map((p) => [`page_text:${p.id}`, at(p.textUpdatedAt)])),
  };
}
/** The revision the reviewer sees for a flag's text. */
const revisionOf = async (flagId: string) => (await viewReviewText(as(staff1), { kind: "flag", flagId }))[0]!.revision;

beforeAll(async () => {
  ({ db, bucket, dispose } = await localD1());
  await seed(db);
});

afterAll(async () => {
  await dispose();
});

beforeEach(async () => {
  await db.delete(moderationFlag);
  await db.delete(printJob);
  await db.delete(orderItem);
  await db.delete(order);
  await db.delete(aiVersion);
  await db.delete(asset);
  await db.delete(auditLog);
  await db.update(family).set({ legalHold: false });
  await db.update(page).set({ text: "Synthetic child text", textUpdatedAt: null, drawingAssetId: null });
  await db.update(book).set({ status: "draft", reviewHold: null, reviewHoldAt: null, reviewHoldBy: null, reviewHoldTwoReviewers: false });
});

describe("listReviewQueue", () => {
  it("allowed: staff see open flags, held books and flagged print orders, with IDs, categories and times only; the view is audited", async () => {
    await updatePageText(as(actors.childA), ids.childPage, phone);
    await db.update(book).set({ reviewHold: "needs_review", reviewHoldAt: new Date() }).where(eq(book.id, ids.bookA2));
    await db.insert(order).values({ id: "order-1", familyId: ids.famA, placedByParentUserId: ids.parentA });
    await db.insert(orderItem).values([
      { id: "item-1", orderId: "order-1", bookId: ids.bookA, product: "softcover_8x8", unitPriceCents: 1000 },
      { id: "item-2", orderId: "order-1", bookId: ids.bookA2, product: "softcover_8x8", unitPriceCents: 1000 },
    ]);
    await db.insert(printJob).values([
      { id: "job-flagged", orderItemId: "item-1", vendor: "synthetic", status: "queued" },
      { id: "job-preflight", orderItemId: "item-2", vendor: "synthetic", status: "preflight_failed" },
    ]);

    const queue = await listReviewQueue(as(staff1));
    expect(queue.flags).toMatchObject([
      { bookId: ids.bookA, source: "text_filter", category: "personal_info", field: "page_text", pagePosition: 0, decision: null, legalHold: false },
    ]);
    expect(queue.heldBooks).toMatchObject([{ bookId: ids.bookA2, hold: "needs_review" }]);
    expect(queue.printJobs.map((j) => [j.printJobId, j.reason]).sort()).toEqual([
      ["job-flagged", "book_held"],
      ["job-preflight", "preflight_failed"],
    ]);
    // Never the book's words.
    // Every text-bearing value in the queue; random UUIDs and timestamps can contain "555" by chance (SS-175).
    expectNoText(queue, ["555", "0199", "Synthetic Book"]);
    expect(await auditRows()).toMatchObject([{ actorType: "staff", actorId: "staff-1", action: "staffQueue.view" }]);
  });

  // Regression (Codex review on PR #57): a job already rendered (SS-97) dropped out of the print-QA list
  // when its book was flagged or held after rendering.
  it("keeps a rendered print job of a held or flagged book in the print-order list", async () => {
    await db.update(book).set({ reviewHold: "blocked", reviewHoldAt: new Date(), reviewHoldBy: "staff-2" }).where(eq(book.id, ids.bookA2));
    await db.insert(order).values({ id: "order-r", familyId: ids.famA, placedByParentUserId: ids.parentA });
    await db.insert(orderItem).values({ id: "item-r", orderId: "order-r", bookId: ids.bookA2, product: "softcover_8x8", unitPriceCents: 1000 });
    await db.insert(printJob).values({ id: "job-rendered", orderItemId: "item-r", vendor: "synthetic", status: "rendered" });
    const queue = await listReviewQueue(as(staff1));
    expect(queue.printJobs.map((j) => [j.printJobId, j.reason])).toEqual([["job-rendered", "book_held"]]);
  });

  it("puts child-safety categories first", async () => {
    await flagChildPage("flag-old", "profanity", new Date(Date.now() - 5000));
    await flagChildPage("flag-safety", "grooming", new Date(Date.now() - 1000));
    const queue = await listReviewQueue(as(staff1));
    expect(queue.flags.map((f) => f.flagId)).toEqual(["flag-safety", "flag-old"]);
  });

  it("denied: the family's parent (with the PIN), a child, another family's parent and child, and the jobs", async () => {
    await flagChildPage();
    await expectDenied(() => listReviewQueue(as(parentAPin)), "staff_not_allowed");
    await expectDenied(() => listReviewQueue(as(actors.childA)), "staff_not_allowed");
    await expectDenied(() => listReviewQueue(as(parentCPin)), "staff_not_allowed");
    await expectDenied(() => listReviewQueue(as(childB)), "staff_not_allowed");
    await expectDenied(() => listReviewQueue(as(retentionJob)), "system_not_allowed");
  });
});

describe("viewReviewText and viewReviewPage: the flagged text and page, read live", () => {
  it("allowed: staff read the field's current text, not a copy; every view is audited", async () => {
    await updatePageText(as(actors.childA), ids.childPage, phone);
    const [flag] = await db.select().from(moderationFlag);
    const ref = { kind: "flag", flagId: flag!.id } as const;

    expect(await viewReviewText(as(staff1), ref)).toEqual([{ field: "page_text", pageId: ids.childPage, pagePosition: 0, text: phone, revision: expect.any(Number) }]);
    // The family changes the words: the reviewer sees the new ones (the flag stays open: personal info).
    await updatePageText(as(actors.childA), ids.childPage, clean);
    expect(await viewReviewText(as(staff1), ref)).toMatchObject([{ text: clean }]);

    const views = (await auditRows()).filter((r) => r.action === "staffReview.viewContext");
    expect(views).toHaveLength(2);
    expect(views[0]).toMatchObject({
      actorType: "staff",
      actorId: "staff-1",
      // Never filed under the family: its parents may read those rows (auditLog.read), and must not learn of a review.
      familyId: null,
      resourceType: "moderation_flag",
      resourceId: flag!.id,
      metadata: { view: "text", resourceFamilyId: ids.famA },
    });
    for (const row of await auditRows()) expect(JSON.stringify(row)).not.toContain("Pip");
  });

  it("allowed: the page on demand, with its drawing reference and the writer's age band only", async () => {
    await flagChildPage();
    const ref = { kind: "flag", flagId: "flag-1" } as const;
    const view = await viewReviewPage(as(staff1), ref);
    expect(view).toEqual({
      pageId: ids.childPage,
      position: 0,
      layout: "picture_top",
      text: "Synthetic child text",
      drawingAssetId: null,
      shownAssetId: null,
      shownIsAiVersion: false,
      writerAgeBand: "5-8",
    });
    expect(JSON.stringify(view)).not.toContain("Kid A");
    expect((await auditRows()).filter((r) => r.action === "staffReview.viewContext")).toHaveLength(1);
  });

  it("the page view names the picture the book shows: a chosen AI version, else the child's original (Codex, PR #45)", async () => {
    await flagChildPage();
    const synthetic = (id: string) => ({ id, familyId: ids.famA, bookId: ids.bookA, kind: "drawing" as const, status: "ready" as const, r2Key: `drawings/${id}`, contentType: "image/png" });
    await db.insert(asset).values([synthetic("asset-original"), synthetic("asset-ai"), synthetic("asset-stale")]);
    await db.update(page).set({ drawingAssetId: "asset-original" }).where(eq(page.id, ids.childPage));
    const ref = { kind: "flag", flagId: "flag-1" } as const;
    const version = (id: string, assetId: string, sourceAssetId: string, chosen: boolean) => ({
      id,
      familyId: ids.famA,
      bookId: ids.bookA,
      pageId: ids.childPage,
      slot: "drawing" as const,
      assetId,
      sourceAssetId,
      feature: "magic_polish" as const,
      provider: "synthetic",
      model: "synthetic-model",
      generatedAt: new Date(),
      chosenAt: chosen ? new Date() : null,
      idleSince: new Date(),
    });

    expect(await viewReviewPage(as(staff1), ref)).toMatchObject({ drawingAssetId: "asset-original", shownAssetId: "asset-original", shownIsAiVersion: false });
    // A chosen version made from an older original isn't what the book shows.
    await db.insert(aiVersion).values(version("v-stale", "asset-stale", "asset-ai", true));
    expect(await viewReviewPage(as(staff1), ref)).toMatchObject({ shownAssetId: "asset-original", shownIsAiVersion: false });
    await db.delete(aiVersion);
    await db.insert(aiVersion).values(version("v-chosen", "asset-ai", "asset-original", true));
    expect(await viewReviewPage(as(staff1), ref)).toMatchObject({ drawingAssetId: "asset-original", shownAssetId: "asset-ai", shownIsAiVersion: true });
    // Both pictures can be opened, audited.
    await issueReviewPictureUrl(as(staff1), media(), ref, "asset-ai");
  });

  it("allowed: a held book's text and any of its pages; a page from another book is refused", async () => {
    await db.update(book).set({ reviewHold: "needs_review", reviewHoldAt: new Date() }).where(eq(book.id, ids.bookA));
    const ref = { kind: "book", bookId: ids.bookA } as const;
    const texts = await viewReviewText(as(staff1), ref);
    expect(texts.map((t) => t.field)).toEqual(["book_title", "page_text", "page_text"]);
    expect(await viewReviewPage(as(staff1), ref, { pageId: ids.coAuthorPage })).toMatchObject({ position: 1, writerAgeBand: null });
    await expect(viewReviewPage(as(staff1), { kind: "book", bookId: ids.bookA2 }, { pageId: ids.childPage })).rejects.toBeInstanceOf(AccessDeniedError);
    await db.update(book).set({ reviewHold: "needs_review" }).where(eq(book.id, ids.bookA2));
    await expect(viewReviewPage(as(staff1), { kind: "book", bookId: ids.bookA2 }, { pageId: ids.childPage })).rejects.toBeInstanceOf(InvalidInputError);
  });

  it("allowed: a drawing on the queued book through a short-lived URL, audited; an asset of another book is refused", async () => {
    await flagChildPage();
    await db.insert(asset).values([
      { id: "asset-a", familyId: ids.famA, bookId: ids.bookA, kind: "drawing", status: "ready", r2Key: "drawings/synthetic-a", contentType: "image/png" },
      { id: "asset-a2", familyId: ids.famA, bookId: ids.bookA2, kind: "drawing", status: "ready", r2Key: "drawings/synthetic-a2", contentType: "image/png" },
    ]);
    const ref = { kind: "flag", flagId: "flag-1" } as const;
    const url = await issueReviewPictureUrl(as(staff1), media(), ref, "asset-a");
    expect(url.url).toMatch(/^\/media\//);
    expect((await auditRows()).filter((r) => r.action === "staffReview.viewContext")).toMatchObject([{ metadata: { view: "picture", assetId: "asset-a" } }]);
    await expect(issueReviewPictureUrl(as(staff1), media(), ref, "asset-a2")).rejects.toBeInstanceOf(InvalidInputError);
  });

  it("denied: staff on a book that isn't under review, the family's parent, a child, another family, a job and a missing flag", async () => {
    const bookRef = { kind: "book", bookId: ids.bookA2 } as const;
    await expectDenied(() => viewReviewText(as(staff1), bookRef), "staff_not_allowed");
    await flagChildPage();
    const ref = { kind: "flag", flagId: "flag-1" } as const;
    await expectDenied(() => viewReviewText(as(parentAPin), ref), "staff_not_allowed");
    await expectDenied(() => viewReviewPage(as(actors.childA), ref), "child_not_allowed");
    await expectDenied(() => viewReviewText(as(actors.coAuthorB), ref), "co_author_not_allowed");
    await expectDenied(() => viewReviewText(as(parentCPin), ref), "outside_family");
    await expectDenied(() => viewReviewPage(as(childB), ref), "outside_family");
    await expectDenied(() => viewReviewText(as(retentionJob), ref), "system_not_allowed");
    await expectDenied(() => viewReviewText(as(staff1), { kind: "flag", flagId: "no-such-flag" }), "not_found");
    // No view row was written for any of them.
    expect((await auditRows()).filter((r) => r.action === "staffReview.viewContext")).toHaveLength(0);
  });

  it("refuses malformed input", async () => {
    await expect(viewReviewText(as(staff1), { kind: "flag", flagId: "" })).rejects.toBeInstanceOf(InvalidInputError);
    await expect(viewReviewText(as(staff1), { kind: "page", flagId: "x" } as never)).rejects.toBeInstanceOf(InvalidInputError);
  });
});

describe("decideReviewItem", () => {
  it("approve: resolves the flag as the reviewer, clears the release gate, audits the reason code and reports the time to resolve", async () => {
    await flagChildPage("flag-1", "personal_info", new Date(Date.now() - 60_000));
    expect((await checkBookForRelease(as(parentAPin), ids.bookA, "book.approve")).cleared).toBe(false);

    const outcome = await decideReviewItem(as(staff1), approve());
    expect(outcome.resolved).toMatchObject({ item: "flag", source: "text_filter", category: "personal_info", decision: "approve" });
    expect(outcome.resolved!.msToResolve).toBeGreaterThanOrEqual(60_000);
    expect(await flagRow("flag-1")).toMatchObject({ status: "resolved", decision: "approved", resolvedBy: staffResolver("staff-1") });

    const [audit] = (await auditRows()).filter((r) => r.action === "staffReview.approve");
    expect(audit).toMatchObject({
      actorType: "staff",
      actorId: "staff-1",
      familyId: null,
      resourceType: "moderation_flag",
      resourceId: "flag-1",
      metadata: { reasonCode: "no_issue_found", bookId: ids.bookA, source: "text_filter", category: "personal_info", resourceFamilyId: ids.famA },
    });
    expect(audit!.occurredAt).toBeInstanceOf(Date);
    expect(await checkBookForRelease(as(parentAPin), ids.bookA, "book.approve")).toMatchObject({ cleared: true });
  });

  it("block: resolves the flag and holds the book, sending an approved book back to review; only a reviewer approving the book lets it through", async () => {
    await flagChildPage();
    await db.update(book).set({ status: "approved" }).where(eq(book.id, ids.bookA));
    expect(await decideReviewItem(as(staff1), { kind: "flag", flagId: "flag-1", decision: "block", reasonCode: "personal_info_present" })).toMatchObject({
      resolved: { decision: "block" },
    });
    expect(await bookRow(ids.bookA)).toMatchObject({ status: "review", reviewHold: "blocked" });
    expect(await checkBookForRelease(as(parentAPin), ids.bookA, "book.approve")).toEqual({
      kind: "private_print",
      cleared: false,
      personalInfo: [],
      changesRequested: [],
      otherReview: true,
    });
    await expect(parentApprove(as(parentAPin), ids.bookA)).rejects.toBeInstanceOf(BookNeedsReviewError);
    // The parent can't clear it, even with the PIN.
    await expectDenied(async () => decideReviewItem(as(parentAPin), { kind: "book", bookId: ids.bookA, decision: "approve", reasonCode: "no_issue_found", revisions: await revs(ids.bookA) }), "staff_not_allowed");

    expect(await decideReviewItem(as(staff2), { kind: "book", bookId: ids.bookA, decision: "approve", reasonCode: "no_issue_found", revisions: await revs(ids.bookA) })).toMatchObject({
      resolved: { item: "book_hold", source: "blocked", decision: "approve" },
    });
    expect(await bookRow(ids.bookA)).toMatchObject({ reviewHold: null });
    expect((await parentApprove(as(parentAPin), ids.bookA)).status).toBe("approved");
    expect((await auditRows()).map((r) => r.action).filter((a) => a.startsWith("staffReview."))).toEqual(["staffReview.block", "staffReview.approve"]);
    // No staff review row is filed under the family, whose parents may read their own rows.
    const filed = await db.select().from(auditLog).where(eq(auditLog.familyId, ids.famA));
    expect(filed.filter((r) => r.actorType === "staff" && r.action.startsWith("staffReview."))).toEqual([]);
  });

  it("request change: keeps the flag open and tells the family where to look (field and page only)", async () => {
    await db.insert(moderationFlag).values({ id: "flag-fan", familyId: ids.famA, bookId: ids.bookA, pageId: ids.coAuthorPage, source: "staff", category: "fan_art" });
    expect(await decideReviewItem(as(staff1), { kind: "flag", flagId: "flag-fan", decision: "request_change", reasonCode: "replace_third_party_ip" })).toEqual({
      resolved: null,
    });
    expect(await flagRow("flag-fan")).toMatchObject({ status: "open", decision: "change_requested" });
    expect(await checkBookForRelease(as(parentAPin), ids.bookA, "book.approve")).toEqual({
      kind: "private_print",
      cleared: false,
      personalInfo: [],
      changesRequested: [{ field: null, pagePosition: 1 }],
      otherReview: false,
    });
    const queue = await listReviewQueue(as(staff1));
    expect(queue.flags).toMatchObject([{ flagId: "flag-fan", decision: "change_requested", changedSinceDecision: false }]);
  });

  it("a request change shows as ready to look at again once the field's words change", async () => {
    await flagChildPage("flag-1", "personal_info");
    await decideReviewItem(as(staff1), { kind: "flag", flagId: "flag-1", decision: "request_change", reasonCode: "remove_personal_info" });
    await new Promise((r) => setTimeout(r, 5));
    await updatePageText(as(actors.childA), ids.childPage, clean);
    const queue = await listReviewQueue(as(staff1));
    expect(queue.flags).toMatchObject([{ flagId: "flag-1", decision: "change_requested", changedSinceDecision: true }]);
    // Still held until a reviewer approves: the parent can't clear personal information.
    expect((await checkBookForRelease(as(parentAPin), ids.bookA, "book.approve")).cleared).toBe(false);
    await decideReviewItem(as(staff1), { kind: "flag", flagId: "flag-1", decision: "approve", reasonCode: "personal_info_removed", revision: await revisionOf("flag-1") });
    expect((await checkBookForRelease(as(parentAPin), ids.bookA, "book.approve")).cleared).toBe(true);
  });

  it("child safety: never a change request, and closing as fine needs a second reviewer after an escalation", async () => {
    await flagChildPage("flag-1", "grooming");
    await expectRefused(() => decideReviewItem(as(staff1), { kind: "flag", flagId: "flag-1", decision: "request_change", reasonCode: "change_language" }), "not_for_this_category");
    await expectRefused(() => decideReviewItem(as(staff1), { kind: "flag", flagId: "flag-1", decision: "approve", reasonCode: "fiction_in_context", revision: 0 }), "second_reviewer_required");

    await decideReviewItem(as(staff1), { kind: "flag", flagId: "flag-1", decision: "escalate", reasonCode: "possible_abuse_disclosure" });
    expect(await flagRow("flag-1")).toMatchObject({ status: "open", decision: "escalated", escalatedBy: "staff-1" });
    await expectRefused(() => decideReviewItem(as(staff1), { kind: "flag", flagId: "flag-1", decision: "escalate", reasonCode: "second_opinion" }), "already_escalated");
    // The person who escalated can't close it themselves.
    await expectRefused(() => decideReviewItem(as(staff1), { kind: "flag", flagId: "flag-1", decision: "approve", reasonCode: "fiction_in_context", revision: 0 }), "second_reviewer_required");
    expect((await listReviewQueue(as(staff1))).flags).toMatchObject([{ flagId: "flag-1", escalatedByMe: true }]);
    expect((await listReviewQueue(as(staff2))).flags).toMatchObject([{ flagId: "flag-1", escalatedByMe: false }]);

    await decideReviewItem(as(staff2), { kind: "flag", flagId: "flag-1", decision: "approve", reasonCode: "fiction_in_context", revision: 0 });
    expect(await flagRow("flag-1")).toMatchObject({ status: "resolved", decision: "approved", resolvedBy: staffResolver("staff-2") });
    // Blocking needs no second reviewer: it is the safe direction.
    await flagChildPage("flag-2", "grooming");
    await decideReviewItem(as(staff1), { kind: "flag", flagId: "flag-2", decision: "block", reasonCode: "unsafe_content" });
    expect(await flagRow("flag-2")).toMatchObject({ decision: "blocked" });
  });

  it("refuses a decision on a flag that is no longer open, a book with no hold, and an unknown reason code", async () => {
    await flagChildPage();
    await decideReviewItem(as(staff1), approve());
    await db.update(book).set({ reviewHold: null }).where(eq(book.id, ids.bookA));
    // The book is no longer under review, so staff are denied outright.
    await expectDenied(() => decideReviewItem(as(staff1), approve()), "staff_not_allowed");

    await flagChildPage("flag-2");
    await db.update(moderationFlag).set({ status: "dismissed" }).where(eq(moderationFlag.id, "flag-2"));
    await flagChildPage("flag-3");
    await expectRefused(() => decideReviewItem(as(staff1), approve("flag-2")), "not_open");
    await expectRefused(async () => decideReviewItem(as(staff1), { kind: "book", bookId: ids.bookA, decision: "approve", reasonCode: "no_issue_found", revisions: await revs(ids.bookA) }), "not_held");
    await expect(decideReviewItem(as(staff1), { kind: "flag", flagId: "flag-3", decision: "approve", reasonCode: "unsafe_content" } as never)).rejects.toBeInstanceOf(InvalidInputError);
    await expect(decideReviewItem(as(staff1), { kind: "book", bookId: ids.bookA, decision: "request_change", reasonCode: "change_language" } as never)).rejects.toBeInstanceOf(InvalidInputError);
    // A flag on stored text can't be approved without the revision the reviewer read.
    await expect(decideReviewItem(as(staff1), { kind: "flag", flagId: "flag-3", decision: "approve", reasonCode: "no_issue_found" })).rejects.toBeInstanceOf(InvalidInputError);
    await expect(decideReviewItem(as(staff1), { ...approve("flag-3"), note: "free text" } as never)).rejects.toBeInstanceOf(InvalidInputError);
  });

  it("approve is bound to the words the reviewer read: an edit in between is refused, and the next look can approve (Codex, PR #45)", async () => {
    await updatePageText(as(actors.childA), ids.childPage, phone);
    const [flag] = await db.select().from(moderationFlag);
    const seen = await revisionOf(flag!.id);
    await new Promise((r) => setTimeout(r, 5));
    // The writer changes the words after the reviewer looked.
    await updatePageText(as(actors.childA), ids.childPage, "Pip called 555-010-0123 to say hi again.");
    await expectRefused(() => decideReviewItem(as(staff1), approve(flag!.id, seen)), "content_changed");
    expect(await flagRow(flag!.id)).toMatchObject({ status: "open", decision: null });
    expect((await auditRows()).filter((r) => r.action === "staffReview.approve")).toHaveLength(0);
    // Reading the new words gives the new revision; that approval goes through.
    const fresh = await revisionOf(flag!.id);
    expect(fresh).toBeGreaterThan(seen);
    await decideReviewItem(as(staff1), approve(flag!.id, fresh));
    expect(await flagRow(flag!.id)).toMatchObject({ status: "resolved", decision: "approved" });
  });

  it("a child-safety block needs a second reviewer to lift, and blocking again doesn't reset that (Codex, PR #45)", async () => {
    await flagChildPage("flag-1", "grooming");
    await decideReviewItem(as(staff1), { kind: "flag", flagId: "flag-1", decision: "block", reasonCode: "unsafe_content" });
    expect(await bookRow(ids.bookA)).toMatchObject({ reviewHold: "blocked", reviewHoldBy: "staff-1", reviewHoldTwoReviewers: true });
    const lift = async () => ({ kind: "book" as const, bookId: ids.bookA, decision: "approve" as const, reasonCode: "fiction_in_context" as const, revisions: await revs(ids.bookA) });
    await expectRefused(async () => decideReviewItem(as(staff1), await lift()), "second_reviewer_required");
    // Blocking the book again (by anyone) keeps the first blocker and the mark.
    await decideReviewItem(as(staff2), { kind: "book", bookId: ids.bookA, decision: "block", reasonCode: "policy_other" });
    expect(await bookRow(ids.bookA)).toMatchObject({ reviewHoldBy: "staff-1", reviewHoldTwoReviewers: true });
    await expectRefused(async () => decideReviewItem(as(staff1), await lift()), "second_reviewer_required");
    await decideReviewItem(as(staff2), await lift());
    expect(await bookRow(ids.bookA)).toMatchObject({ reviewHold: null, reviewHoldBy: null, reviewHoldTwoReviewers: false });
  });

  it("a child-safety block on a book another reviewer already blocked makes the safety reviewer the setter (Codex, PR #45)", async () => {
    await flagChildPage("flag-other", "profanity");
    await flagChildPage("flag-safety", "grooming");
    // A blocks for an unrelated reason; B then blocks the grooming flag.
    await decideReviewItem(as(staff1), { kind: "flag", flagId: "flag-other", decision: "block", reasonCode: "policy_other" });
    expect(await bookRow(ids.bookA)).toMatchObject({ reviewHoldBy: "staff-1", reviewHoldTwoReviewers: false });
    await decideReviewItem(as(staff2), { kind: "flag", flagId: "flag-safety", decision: "block", reasonCode: "unsafe_content" });
    expect(await bookRow(ids.bookA)).toMatchObject({ reviewHold: "blocked", reviewHoldBy: "staff-2", reviewHoldTwoReviewers: true });
    const lift = async () => ({ kind: "book" as const, bookId: ids.bookA, decision: "approve" as const, reasonCode: "fiction_in_context" as const, revisions: await revs(ids.bookA) });
    // B reviewed the safety flag, so B can't lift it alone; A can, as the second person.
    await expectRefused(async () => decideReviewItem(as(staff2), await lift()), "second_reviewer_required");
    await decideReviewItem(as(staff1), await lift());
    expect(await bookRow(ids.bookA)).toMatchObject({ reviewHold: null });
  });

  it("blocking an escalated flag of any category leaves a hold that needs a second reviewer (Codex, PR #45)", async () => {
    await db.insert(moderationFlag).values({ id: "flag-fan", familyId: ids.famA, bookId: ids.bookA, pageId: ids.coAuthorPage, source: "staff", category: "fan_art" });
    await decideReviewItem(as(staff1), { kind: "flag", flagId: "flag-fan", decision: "escalate", reasonCode: "legal_question" });
    // The escalating reviewer can't approve the flag, and blocking it doesn't open a one-person way out.
    await expectRefused(() => decideReviewItem(as(staff1), { kind: "flag", flagId: "flag-fan", decision: "approve", reasonCode: "no_issue_found" }), "second_reviewer_required");
    await decideReviewItem(as(staff1), { kind: "flag", flagId: "flag-fan", decision: "block", reasonCode: "third_party_ip" });
    expect(await bookRow(ids.bookA)).toMatchObject({ reviewHold: "blocked", reviewHoldBy: "staff-1", reviewHoldTwoReviewers: true });
    const lift = async () => ({ kind: "book" as const, bookId: ids.bookA, decision: "approve" as const, reasonCode: "no_issue_found" as const, revisions: await revs(ids.bookA) });
    await expectRefused(async () => decideReviewItem(as(staff1), await lift()), "second_reviewer_required");
    await decideReviewItem(as(staff2), await lift());
    expect(await bookRow(ids.bookA)).toMatchObject({ reviewHold: null, reviewHoldTwoReviewers: false });
  });

  it("any other block can be lifted by the reviewer who set it", async () => {
    await flagChildPage("flag-1", "profanity");
    await decideReviewItem(as(staff1), { kind: "flag", flagId: "flag-1", decision: "block", reasonCode: "policy_other" });
    expect(await bookRow(ids.bookA)).toMatchObject({ reviewHold: "blocked", reviewHoldTwoReviewers: false });
    await decideReviewItem(as(staff1), { kind: "book", bookId: ids.bookA, decision: "approve", reasonCode: "no_issue_found", revisions: await revs(ids.bookA) });
    expect(await bookRow(ids.bookA)).toMatchObject({ reviewHold: null });
    await db.update(book).set({ reviewHold: "needs_review", reviewHoldBy: "job:retention" }).where(eq(book.id, ids.bookA));
    await expectRefused(() => decideReviewItem(as(staff1), { kind: "book", bookId: ids.bookA, decision: "escalate", reasonCode: "second_opinion" }), "not_for_this_category");
  });

  it("a reviewer who loses a race leaves no audit row for the refused decision (Codex, PR #45)", async () => {
    /** A context whose next batch runs just after another reviewer's change landed. */
    const racing = (actor: Actor, other: () => Promise<unknown>): AccessContext => {
      const proxy = new Proxy(db, {
        get(target, key, receiver) {
          if (key === "batch") {
            return async (statements: Parameters<Database["batch"]>[0]) => {
              await other();
              return target.batch(statements);
            };
          }
          return Reflect.get(target, key, receiver) as unknown;
        },
      });
      return { db: proxy, actor };
    };
    const decisions = async () => (await auditRows()).filter((r) => r.action.startsWith("staffReview.") && r.action !== "staffReview.viewContext");

    // A held book: the other reviewer lifts it first.
    await db.update(book).set({ reviewHold: "needs_review", reviewHoldAt: new Date(), reviewHoldBy: "job:retention" }).where(eq(book.id, ids.bookA));
    const lift = async () => ({ kind: "book" as const, bookId: ids.bookA, decision: "approve" as const, reasonCode: "no_issue_found" as const, revisions: await revs(ids.bookA) });
    const liftFirst = () => db.update(book).set({ reviewHold: null, reviewHoldBy: null }).where(eq(book.id, ids.bookA));
    await expectRefused(async () => decideReviewItem(racing(staff1, liftFirst), await lift()), "not_held");
    expect(await decisions()).toEqual([]);

    // A flag: the other reviewer resolves it first.
    await flagChildPage();
    const resolveFirst = () => db.update(moderationFlag).set({ status: "resolved", resolvedBy: "staff:staff-2", resolvedAt: new Date() }).where(eq(moderationFlag.id, "flag-1"));
    await expectRefused(() => decideReviewItem(racing(staff1, resolveFirst), approve()), "not_open");
    await db.update(moderationFlag).set({ status: "open", resolvedBy: null, resolvedAt: null }).where(eq(moderationFlag.id, "flag-1"));
    await expectRefused(() => decideReviewItem(racing(staff1, resolveFirst), { kind: "flag", flagId: "flag-1", decision: "block", reasonCode: "policy_other" }), "not_open");
    expect(await decisions()).toEqual([]);
    expect(await bookRow(ids.bookA)).toMatchObject({ reviewHold: null });

    // A flag escalated by someone else just before the block lands: the block
    // retries from the fresh flag, so the hold needs two reviewers (Codex, PR #45).
    await db.update(moderationFlag).set({ status: "open", resolvedBy: null, resolvedAt: null }).where(eq(moderationFlag.id, "flag-1"));
    await db.insert(moderationFlag).values({ id: "flag-fan-race", familyId: ids.famA, bookId: ids.bookA, pageId: ids.coAuthorPage, source: "staff", category: "fan_art" });
    const escalateFirst = () => db.update(moderationFlag).set({ decision: "escalated", escalatedBy: "staff-2", escalatedAt: new Date() }).where(eq(moderationFlag.id, "flag-fan-race"));
    await decideReviewItem(racing(staff1, escalateFirst), { kind: "flag", flagId: "flag-fan-race", decision: "block", reasonCode: "third_party_ip" });
    expect(await flagRow("flag-fan-race")).toMatchObject({ status: "resolved", decision: "blocked", escalatedBy: "staff-2" });
    expect(await bookRow(ids.bookA)).toMatchObject({ reviewHold: "blocked", reviewHoldBy: "staff-1", reviewHoldTwoReviewers: true });
    expect((await decisions()).map((r) => r.action)).toEqual(["staffReview.block"]);
    await db.delete(moderationFlag).where(eq(moderationFlag.id, "flag-fan-race"));
    await db.delete(auditLog);
    await db.update(book).set({ reviewHold: null, reviewHoldBy: null, reviewHoldTwoReviewers: false }).where(eq(book.id, ids.bookA));

    // Without a race, the same decisions are audited once each.
    await db.update(moderationFlag).set({ status: "open", resolvedBy: null, resolvedAt: null }).where(eq(moderationFlag.id, "flag-1"));
    await decideReviewItem(as(staff1), { kind: "flag", flagId: "flag-1", decision: "block", reasonCode: "policy_other" });
    await decideReviewItem(as(staff1), await lift());
    expect((await decisions()).map((r) => r.action)).toEqual(["staffReview.block", "staffReview.approve"]);
  });

  it("denied: the family's parent (with the PIN), a child, a co-author, another family, a job and staff on a book not under review", async () => {
    await flagChildPage();
    await expectDenied(() => decideReviewItem(as(parentAPin), approve()), "staff_not_allowed");
    await expectDenied(() => decideReviewItem(as(actors.childA), approve()), "child_not_allowed");
    await expectDenied(() => decideReviewItem(as(actors.coAuthorB), approve()), "co_author_not_allowed");
    await expectDenied(() => decideReviewItem(as(parentCPin), approve()), "outside_family");
    await expectDenied(() => decideReviewItem(as(childB), approve()), "outside_family");
    await expectDenied(() => decideReviewItem(as(retentionJob), approve()), "system_not_allowed");
    await expectDenied(() => decideReviewItem(as(staff1), { kind: "book", bookId: ids.bookA2, decision: "block", reasonCode: "policy_other" }), "staff_not_allowed");
    expect(await flagRow("flag-1")).toMatchObject({ status: "open", decision: null });
  });
});

describe("the retention backstop keeps a book held for review (SS-110 fix to SS-115)", () => {
  it("end to end: a never-resolved flag deleted at 24 months leaves a needs_review hold that only a reviewer clears", async () => {
    const t0 = Date.now();
    await updatePageText(as(actors.childA), ids.childPage, phone);
    await db.update(moderationFlag).set({ createdAt: new Date(t0 - 731 * day) });
    await updatePageText(as(actors.childA), ids.childPage, clean);
    expect((await checkBookForRelease(as(parentAPin), ids.bookA, "book.approve")).cleared).toBe(false);

    expect(await purgeResolvedModerationFlags(as(retentionJob), t0)).toMatchObject({ deleted: 1 });
    expect(await db.select().from(moderationFlag)).toHaveLength(0);
    expect(await bookRow(ids.bookA)).toMatchObject({ reviewHold: "needs_review" });

    // Still held: the parent can't approve, share or publish it, even with the PIN.
    expect(await checkBookForRelease(as(parentAPin), ids.bookA, "book.approve")).toEqual({
      kind: "private_print",
      cleared: false,
      personalInfo: [],
      changesRequested: [],
      otherReview: true,
    });
    await expect(parentApprove(as(parentAPin), ids.bookA)).rejects.toBeInstanceOf(BookNeedsReviewError);
    await expectDenied(async () => decideReviewItem(as(parentAPin), { kind: "book", bookId: ids.bookA, decision: "approve", reasonCode: "no_issue_found", revisions: await revs(ids.bookA) }), "staff_not_allowed");

    // A reviewer finds it in the queue, reads the book and clears the hold.
    expect((await listReviewQueue(as(staff1))).heldBooks).toMatchObject([{ bookId: ids.bookA, hold: "needs_review" }]);
    expect(await viewReviewText(as(staff1), { kind: "book", bookId: ids.bookA })).toContainEqual({ field: "page_text", pageId: ids.childPage, pagePosition: 0, text: clean, revision: expect.any(Number) });
    const outcome = await decideReviewItem(as(staff1), { kind: "book", bookId: ids.bookA, decision: "approve", reasonCode: "personal_info_removed", revisions: await revs(ids.bookA) });
    expect(outcome.resolved).toMatchObject({ item: "book_hold", source: "needs_review", category: null });
    expect((await parentApprove(as(parentAPin), ids.bookA)).status).toBe("approved");
  });

  it("a dropped AI output's flag leaves no hold, a later night doesn't hold again, and a legal hold keeps the flag and sets nothing", async () => {
    const t0 = Date.now();
    await db.insert(moderationFlag).values({
      id: "flag-ai",
      familyId: ids.famA,
      bookId: ids.bookA,
      pageId: ids.childPage,
      source: "ai_output",
      category: "violence",
      aiFeature: "story_coach",
      createdAt: new Date(t0 - 731 * day),
    });
    expect(await purgeResolvedModerationFlags(as(retentionJob), t0)).toMatchObject({ deleted: 1 });
    expect(await bookRow(ids.bookA)).toMatchObject({ reviewHold: null });

    await flagChildPage("flag-old", "profanity", new Date(t0 - 731 * day));
    await db.update(family).set({ legalHold: true }).where(eq(family.id, ids.famA));
    expect(await purgeResolvedModerationFlags(as(retentionJob), t0)).toMatchObject({ deleted: 0, held: 1 });
    expect(await flagRow("flag-old")).toBeDefined();
    expect(await bookRow(ids.bookA)).toMatchObject({ reviewHold: null });
  });

  it("doesn't change an existing blocked hold into needs_review", async () => {
    const t0 = Date.now();
    await flagChildPage("flag-old", "profanity", new Date(t0 - 731 * day));
    await db.update(book).set({ reviewHold: "blocked", reviewHoldAt: new Date(t0 - day) }).where(eq(book.id, ids.bookA));
    await purgeResolvedModerationFlags(as(retentionJob), t0);
    expect(await bookRow(ids.bookA)).toMatchObject({ reviewHold: "blocked" });
    expect(await db.select().from(moderationFlag).where(and(eq(moderationFlag.id, "flag-old")))).toHaveLength(0);
  });

  it("a child-safety flag deleted unreviewed leaves a hold that needs an escalation and a second reviewer (Codex follow-up, PR #45)", async () => {
    const t0 = Date.now();
    await flagChildPage("flag-old", "grooming", new Date(t0 - 731 * day));
    await purgeResolvedModerationFlags(as(retentionJob), t0);
    expect(await bookRow(ids.bookA)).toMatchObject({ reviewHold: "needs_review", reviewHoldBy: "job:retention", reviewHoldTwoReviewers: true });

    const lift = async () => ({ kind: "book" as const, bookId: ids.bookA, decision: "approve" as const, reasonCode: "fiction_in_context" as const, revisions: await revs(ids.bookA) });
    await expectRefused(async () => decideReviewItem(as(staff1), await lift()), "second_reviewer_required");
    await decideReviewItem(as(staff1), { kind: "book", bookId: ids.bookA, decision: "escalate", reasonCode: "possible_abuse_disclosure" });
    expect(await bookRow(ids.bookA)).toMatchObject({ reviewHold: "needs_review", reviewHoldBy: "staff-1" });
    await expectRefused(() => decideReviewItem(as(staff2), { kind: "book", bookId: ids.bookA, decision: "escalate", reasonCode: "second_opinion" }), "already_escalated");
    await expectRefused(async () => decideReviewItem(as(staff1), await lift()), "second_reviewer_required");
    await decideReviewItem(as(staff2), await lift());
    expect(await bookRow(ids.bookA)).toMatchObject({ reviewHold: null });
    expect((await checkBookForRelease(as(parentAPin), ids.bookA, "book.approve")).cleared).toBe(true);
  });

  it("blocking a child-safety needs_review hold keeps the mark", async () => {
    const t0 = Date.now();
    await flagChildPage("flag-old", "self_harm", new Date(t0 - 731 * day));
    await purgeResolvedModerationFlags(as(retentionJob), t0);
    await decideReviewItem(as(staff1), { kind: "book", bookId: ids.bookA, decision: "block", reasonCode: "unsafe_content" });
    expect(await bookRow(ids.bookA)).toMatchObject({ reviewHold: "blocked", reviewHoldBy: "staff-1", reviewHoldTwoReviewers: true });
    await expectRefused(async () => decideReviewItem(as(staff1), { kind: "book", bookId: ids.bookA, decision: "approve", reasonCode: "no_issue_found", revisions: await revs(ids.bookA) }), "second_reviewer_required");
  });

  it("a child-safety flag deleted unreviewed on a book already held for another reason adds the mark to that hold (Codex, PR #45)", async () => {
    const t0 = Date.now();
    await flagChildPage("flag-old", "grooming", new Date(t0 - 731 * day));
    await db.update(book).set({ reviewHold: "blocked", reviewHoldAt: new Date(t0 - day), reviewHoldBy: "staff-1", reviewHoldTwoReviewers: false }).where(eq(book.id, ids.bookA));
    await purgeResolvedModerationFlags(as(retentionJob), t0);
    expect(await db.select().from(moderationFlag)).toHaveLength(0);
    // Still blocked, now child-safety, and handed back to the job: escalate first, then someone else lifts it.
    expect(await bookRow(ids.bookA)).toMatchObject({ reviewHold: "blocked", reviewHoldBy: "job:retention", reviewHoldTwoReviewers: true });
    const lift = async () => ({ kind: "book" as const, bookId: ids.bookA, decision: "approve" as const, reasonCode: "no_issue_found" as const, revisions: await revs(ids.bookA) });
    await expectRefused(async () => decideReviewItem(as(staff1), await lift()), "second_reviewer_required");
    await decideReviewItem(as(staff1), { kind: "book", bookId: ids.bookA, decision: "escalate", reasonCode: "possible_abuse_disclosure" });
    await expectRefused(async () => decideReviewItem(as(staff1), await lift()), "second_reviewer_required");
    await decideReviewItem(as(staff2), await lift());
    expect(await bookRow(ids.bookA)).toMatchObject({ reviewHold: null });
  });

  it("lifting a backstop hold on unchanged flagged words sticks: the release gate doesn't raise them again (Codex, PR #45)", async () => {
    const t0 = Date.now();
    await updatePageText(as(actors.childA), ids.childPage, phone);
    await db.update(moderationFlag).set({ createdAt: new Date(t0 - 731 * day) });
    await purgeResolvedModerationFlags(as(retentionJob), t0);
    expect(await bookRow(ids.bookA)).toMatchObject({ reviewHold: "needs_review" });

    // The reviewer reads the book and accepts the words as they are (a false positive, say).
    const texts = await viewReviewText(as(staff1), { kind: "book", bookId: ids.bookA });
    const revisions = Object.fromEntries(texts.map((t) => [revisionKey(t), t.revision]));
    await decideReviewItem(as(staff1), { kind: "book", bookId: ids.bookA, decision: "approve", reasonCode: "no_issue_found", revisions });

    // The decision is recorded against those words, so the gate clears and stays clear.
    expect(await db.select().from(moderationFlag)).toMatchObject([
      { category: "personal_info", field: "page_text", pageId: ids.childPage, status: "resolved", decision: "approved", resolvedBy: staffResolver("staff-1") },
    ]);
    expect(await checkBookForRelease(as(parentAPin), ids.bookA, "book.approve")).toMatchObject({ cleared: true });
    expect(await db.select().from(moderationFlag).where(eq(moderationFlag.status, "open"))).toHaveLength(0);
    // New words still get a new check.
    await new Promise((r) => setTimeout(r, 5));
    await updatePageText(as(actors.childA), ids.childPage, "Pip called 555-010-0177 today.");
    expect((await checkBookForRelease(as(parentAPin), ids.bookA, "book.approve")).cleared).toBe(false);
  });

  it("lifting a hold is refused if any of the book's words changed since the reviewer read them (Codex, PR #45)", async () => {
    await db.update(book).set({ reviewHold: "needs_review", reviewHoldAt: new Date(), reviewHoldBy: "job:retention" }).where(eq(book.id, ids.bookA));
    const texts = await viewReviewText(as(staff1), { kind: "book", bookId: ids.bookA });
    const revisions = Object.fromEntries(texts.map((t) => [revisionKey(t), t.revision]));
    await new Promise((r) => setTimeout(r, 5));
    await updatePageText(as(actors.childA), ids.childPage, clean);
    await expectRefused(() => decideReviewItem(as(staff1), { kind: "book", bookId: ids.bookA, decision: "approve", reasonCode: "no_issue_found", revisions }), "content_changed");
    expect(await bookRow(ids.bookA)).toMatchObject({ reviewHold: "needs_review" });
    expect((await auditRows()).filter((r) => r.action === "staffReview.approve")).toHaveLength(0);
    // A missing field counts as unread.
    await expectRefused(() => decideReviewItem(as(staff1), { kind: "book", bookId: ids.bookA, decision: "approve", reasonCode: "no_issue_found", revisions: {} }), "content_changed");
  });

  it("an escalated flag the backstop deletes unresolved keeps the two-reviewer rule on its hold (Codex, PR #45)", async () => {
    const t0 = Date.now();
    await flagChildPage("flag-old", "profanity", new Date(t0 - 731 * day));
    await db.update(moderationFlag).set({ decision: "escalated", escalatedBy: "staff-1", escalatedAt: new Date(t0 - 700 * day) }).where(eq(moderationFlag.id, "flag-old"));
    await purgeResolvedModerationFlags(as(retentionJob), t0);
    expect(await bookRow(ids.bookA)).toMatchObject({ reviewHold: "needs_review", reviewHoldBy: "job:retention", reviewHoldTwoReviewers: true });
    const lift = async () => ({ kind: "book" as const, bookId: ids.bookA, decision: "approve" as const, reasonCode: "no_issue_found" as const, revisions: await revs(ids.bookA) });
    await expectRefused(async () => decideReviewItem(as(staff1), await lift()), "second_reviewer_required");
    await decideReviewItem(as(staff1), { kind: "book", bookId: ids.bookA, decision: "escalate", reasonCode: "second_opinion" });
    await expectRefused(async () => decideReviewItem(as(staff1), await lift()), "second_reviewer_required");
    await decideReviewItem(as(staff2), await lift());
    expect(await bookRow(ids.bookA)).toMatchObject({ reviewHold: null });
  });
});

// Every decision path against every provenance (coordinator, PR #45): the
// data-access code must agree with the one rule in reviewRules.ts, so a path
// that skips or bends the second-reviewer rule fails here.
describe("the second-reviewer rule, table-driven: every path agrees with reviewRules.ts", () => {
  type FlagCase = { readonly name: string; readonly category: "profanity" | "grooming"; readonly escalatedBy: string | null };
  const flagCases: FlagCase[] = (["profanity", "grooming"] as const).flatMap((category) =>
    [null, "staff-1", "staff-2"].map((escalatedBy) => ({ name: `${category}, escalated by ${escalatedBy ?? "no one"}`, category, escalatedBy })),
  );
  const holdCases: (HoldState | null)[] = [
    null,
    { hold: "blocked", heldBy: "staff-2", twoReviewers: false },
    { hold: "blocked", heldBy: "staff-2", twoReviewers: true },
    { hold: "needs_review", heldBy: jobReviewer, twoReviewers: false },
    { hold: "needs_review", heldBy: jobReviewer, twoReviewers: true },
    { hold: "needs_review", heldBy: "staff-2", twoReviewers: true },
    // What the backstop leaves on a held book that gains the mark, and an old hold with no setter.
    { hold: "blocked", heldBy: jobReviewer, twoReviewers: true },
    { hold: "blocked", heldBy: null, twoReviewers: false },
  ];
  const holdName = (h: HoldState | null) => (h === null ? "no hold" : `${h.hold} by ${h.heldBy}${h.twoReviewers ? ", two reviewers" : ""}`);
  const staff = ["staff-1", "staff-2", "staff-3"] as const;
  const actor = (staffId: string): Actor => ({ kind: "admin", staffId });

  async function setHold(h: HoldState | null) {
    await db
      .update(book)
      .set(h === null ? { reviewHold: null, reviewHoldBy: null, reviewHoldTwoReviewers: false } : { reviewHold: h.hold, reviewHoldAt: new Date(), reviewHoldBy: h.heldBy, reviewHoldTwoReviewers: h.twoReviewers })
      .where(eq(book.id, ids.bookA));
  }
  async function addFlag(f: FlagCase, createdAt = new Date(Date.now() - 1000)) {
    await flagChildPage("flag-t", f.category, createdAt);
    if (f.escalatedBy !== null) {
      await db.update(moderationFlag).set({ decision: "escalated", escalatedBy: f.escalatedBy, escalatedAt: createdAt }).where(eq(moderationFlag.id, "flag-t"));
    }
  }
  async function holdNow(): Promise<HoldState | null> {
    const row = await bookRow(ids.bookA);
    return row?.reviewHold ? { hold: row.reviewHold, heldBy: row.reviewHoldBy, twoReviewers: row.reviewHoldTwoReviewers } : null;
  }
  /** Run a decision: null when it went through, else the refusal reason. */
  async function outcome(run: () => Promise<unknown>): Promise<string | null> {
    try {
      await run();
      return null;
    } catch (error) {
      if (error instanceof ReviewNotAllowedError) return error.reason;
      throw error;
    }
  }
  const lift = async (staffId: string) =>
    outcome(async () =>
      decideReviewItem(as(actor(staffId)), { kind: "book", bookId: ids.bookA, decision: "approve", reasonCode: "no_issue_found", revisions: await revs(ids.bookA) }),
    );

  it.each(flagCases.flatMap((f) => staff.map((s) => [f.name, s, f] as const)))("approving a flag (%s) as %s", async (_name, staffId, f) => {
    await addFlag(f);
    const want = clearRefusal(flagProvenance(f), staffId);
    expect(await outcome(() => decideReviewItem(as(actor(staffId)), approve("flag-t")))).toBe(want);
  });

  it.each(flagCases.flatMap((f) => holdCases.map((h) => [f.name, holdName(h), f, h] as const)))(
    "blocking a flag (%s) on a book with %s, then lifting the hold",
    async (_f, _h, f, h) => {
      await addFlag(f);
      await setHold(h);
      await decideReviewItem(as(actor("staff-1")), { kind: "flag", flagId: "flag-t", decision: "block", reasonCode: "policy_other" });
      const want = provenanceAfterBlock(h, flagProvenance(f), "staff-1");
      expect(await holdNow()).toEqual({ hold: "blocked", ...want });
      for (const staffId of staff) {
        const expected = clearRefusal(holdProvenance({ hold: "blocked", ...want }), staffId);
        expect(await lift(staffId), staffId).toBe(expected);
        if (expected === null) break;
      }
    },
  );

  it.each(holdCases.filter((h) => h !== null).map((h) => [holdName(h), h] as const))("blocking the book with %s, then lifting the hold", async (_h, h) => {
    await setHold(h);
    await decideReviewItem(as(actor("staff-1")), { kind: "book", bookId: ids.bookA, decision: "block", reasonCode: "policy_other" });
    const want = provenanceAfterBlock(h, { twoReviewers: false, firstReviewer: null }, "staff-1");
    expect(await holdNow()).toEqual({ hold: "blocked", ...want });
    for (const staffId of staff) {
      const expected = clearRefusal(holdProvenance({ hold: "blocked", ...want }), staffId);
      expect(await lift(staffId), staffId).toBe(expected);
      if (expected === null) break;
    }
  });

  it.each(flagCases.flatMap((f) => holdCases.map((h) => [f.name, holdName(h), f, h] as const)))(
    "the backstop deleting a flag (%s) on a book with %s, then escalating and lifting the hold",
    async (_f, _h, f, h) => {
      const t0 = Date.now();
      await addFlag(f, new Date(t0 - 731 * day));
      await setHold(h);
      await purgeResolvedModerationFlags(as(retentionJob), t0);
      const want = provenanceAfterBackstop(h, flagProvenance(f).twoReviewers);
      expect(await holdNow()).toEqual(want);
      // Escalating: whoever may.
      const escalation = escalateRefusal(want);
      expect(await outcome(() => decideReviewItem(as(actor("staff-1")), { kind: "book", bookId: ids.bookA, decision: "escalate", reasonCode: "second_opinion" }))).toBe(escalation);
      const after = escalation === null ? { ...want, heldBy: "staff-1" } : want;
      for (const staffId of staff) {
        const expected = clearRefusal(holdProvenance(after), staffId);
        expect(await lift(staffId), staffId).toBe(expected);
        if (expected === null) break;
      }
    },
  );
});

// The parent's narrow path (SS-173) against every provenance: keeping a flag
// for a private print, and what a stored keep does at the release gate, must
// agree with parentKeepRefusal and parentKeepCounts in reviewRules.ts. The
// parent never reaches a staff path, and a keep never changes what a
// reviewer may do.
describe("the parent keep rule, table-driven: every path agrees with reviewRules.ts", () => {
  type Category = "personal_info" | "profanity" | "grooming" | "self_harm";
  type ParentFlagCase = {
    readonly name: string;
    readonly category: Category;
    readonly decision: "escalated" | "change_requested" | null;
    readonly escalatedBy: string | null;
  };
  const decisions = [
    { decision: null, escalatedBy: null },
    { decision: "escalated", escalatedBy: "staff-1" },
    { decision: "change_requested", escalatedBy: null },
  ] as const;
  const flagCases: ParentFlagCase[] = (["personal_info", "profanity", "grooming", "self_harm"] as const).flatMap((category) =>
    decisions.map((d) => ({ name: `${category}, ${d.decision ?? "undecided"}`, category, ...d })),
  );
  const holdCases: (HoldState | null)[] = [
    null,
    { hold: "blocked", heldBy: "staff-2", twoReviewers: false },
    { hold: "blocked", heldBy: "staff-2", twoReviewers: true },
    { hold: "needs_review", heldBy: jobReviewer, twoReviewers: false },
    { hold: "needs_review", heldBy: jobReviewer, twoReviewers: true },
  ];
  const holdName = (h: HoldState | null) => (h === null ? "no hold" : `${h.hold} by ${h.heldBy}${h.twoReviewers ? ", two reviewers" : ""}`);
  const cases = flagCases.flatMap((f) => holdCases.map((h) => [f.name, holdName(h), f, h] as const));
  // Share links and the gallery are separate consents (SS-62): granted here, so only the flags decide.
  beforeAll(async () => {
    await grant(db, ids.famA, ["share_links", "gallery"], ids.parentA);
  });
  const asFlag = (f: ParentFlagCase) => ({ source: "text_filter", field: "page_text", category: f.category, decision: f.decision, escalatedBy: f.escalatedBy });

  async function setUp(f: ParentFlagCase, h: HoldState | null, kept: boolean) {
    await flagChildPage("flag-p", f.category);
    await db
      .update(moderationFlag)
      .set({
        decision: f.decision,
        escalatedBy: f.escalatedBy,
        escalatedAt: f.escalatedBy === null ? null : new Date(),
        // A keep stored earlier, at the field's current revision (0: the seed's text).
        ...(kept ? { keptForPrintBy: ids.parentA, keptForPrintAt: new Date(), keptForPrintRevision: 0 } : {}),
      })
      .where(eq(moderationFlag.id, "flag-p"));
    await db
      .update(book)
      .set(h === null ? { reviewHold: null, reviewHoldBy: null, reviewHoldTwoReviewers: false } : { reviewHold: h.hold, reviewHoldAt: new Date(), reviewHoldBy: h.heldBy, reviewHoldTwoReviewers: h.twoReviewers })
      .where(eq(book.id, ids.bookA));
  }

  it.each(cases)("the parent keeping a flag (%s) on a book with %s", async (_f, _h, f, h) => {
    await setUp(f, h, false);
    const want = parentKeepRefusal(asFlag(f), h);
    const got = await keepForPrivatePrint(as(parentAPin), { bookId: ids.bookA, field: "page_text", pageId: ids.childPage, revision: 0 }).then(
      () => null,
      (e: unknown) => {
        if (e instanceof KeepNotAllowedError) return e.reason;
        throw e;
      },
    );
    // Only personal-info flags are looked up: any other category has nothing to keep.
    expect(got).toBe(f.category === "personal_info" ? want : "no_flag");
    if (f.category !== "personal_info") expect(want).not.toBeNull();
    expect((await flagRow("flag-p"))?.keptForPrintBy).toBe(got === null ? ids.parentA : null);
  });

  it.each(cases)("a stored keep on a flag (%s) on a book with %s, at the release gate", async (_f, _h, f, h) => {
    await setUp(f, h, true);
    const counts = parentKeepCounts(asFlag(f), h, { keptRevision: 0, currentRevision: 0 });
    // The gate re-scans first, and the seed's words hold no profanity, so a
    // profanity flag clears by itself (SS-106), keep or not.
    const selfClears = f.category === "profanity";
    // Private print: only this flag (and the hold) can hold the book.
    const print = await checkBookForRelease(as(parentAPin), ids.bookA, "book.approve");
    expect(print.cleared).toBe((counts || selfClears) && h === null);
    const approved = await parentApprove(as(parentAPin), ids.bookA).then(
      () => true,
      (e: unknown) => {
        if (e instanceof BookNeedsReviewError) return false;
        throw e;
      },
    );
    expect(approved).toBe((counts || selfClears) && h === null);
    if (f.category === "personal_info") expect(print.personalInfo[0]?.keptForPrivatePrint).toBe(counts);
    // Public releases: a keep never counts.
    for (const action of ["book.createShareLink", "book.publishToGallery"] as const) {
      expect((await checkBookForRelease(as(parentAPin), ids.bookA, action)).cleared, action).toBe(selfClears && h === null);
    }
  });

  it.each(flagCases.filter((f) => f.decision !== "change_requested").map((f) => [f.name, f] as const))(
    "a keep doesn't change who may approve a flag (%s)",
    async (_f, f) => {
      await setUp(f, null, true);
      const want = clearRefusal(flagProvenance(f), "staff-2");
      const got = await decideReviewItem(as(staff2), approve("flag-p")).then(
        () => null,
        (e: unknown) => {
          if (e instanceof ReviewNotAllowedError) return e.reason;
          throw e;
        },
      );
      expect(got).toBe(want);
    },
  );

  it("the parent never reaches a staff path, PIN or not", async () => {
    await flagChildPage("flag-p", "personal_info");
    for (const actor of [parentAPin, actors.parentA]) {
      await expectDenied(() => decideReviewItem(as(actor), approve("flag-p")), "staff_not_allowed");
      await expectDenied(() => decideReviewItem(as(actor), { kind: "book", bookId: ids.bookA, decision: "approve", reasonCode: "no_issue_found", revisions: {} }), "staff_not_allowed");
    }
  });
});
