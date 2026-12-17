import type { Actor } from "@storybook-studio/policy";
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
  keepForPrivatePrint,
  KeepNotAllowedError,
  listReviewQueue,
  updateBookTitle,
  updatePageText,
  type AccessContext,
  type Database,
  type MediaBucket,
  type KeepForPrivatePrintInput,
  type ReviewDecisionInput,
} from "../../src/access";
import { auditLog, book, cover, moderationFlag, page } from "../../src/schema";
import { localD1 } from "./d1";
import { actors, child, grant, ids, parent, seed } from "./seed";

// Keeping a personal-information flag for a private print (SS-173), against a
// local D1: the family's parent, with the grown-up PIN, may keep a personal-
// info flag on the book's stored story text. It then lets the book through the
// private-print release (book.approve) only; share links and the gallery are
// still held. The keep lapses when the field's words change. Every keep is
// audited with IDs, codes and times only.
//
// Synthetic data only: made-up names ("Testville", "Testperson"), 555-01xx
// numbers. The no-text sentinels ("Testville", "Elementary", "Testperson")
// hold letters outside a-f, so they can never appear in a UUID (SS-175).

let db: Database;
let bucket: MediaBucket;
let dispose: () => Promise<void>;
const as = (actor: Actor): AccessContext => ({ db, actor });
// SS-96: a book reaches the gate through `review`, as the real flow does: the
// parent sends it, then approves it with the grown-up PIN, checked as the hardcover.
const approve = async (ctx: AccessContext, bookId: string) => {
  await submitBookForReview(ctx, bookId);
  return approveBook(ctx, bucket, bookId, "hardcover_8_5x8_5");
};

const parentAPin = parent(ids.parentA, ids.famA, true);
const parentCPin = parent(ids.parentC, ids.famC, true);
const coAuthorBPin = parent(ids.parentB, ids.famB, true);
const childB = child(ids.childB, ids.famB, ids.parentB);
const staff1: Actor = { kind: "admin", staffId: "staff-1" };

const school = "Pip goes to Testville Elementary.";
const otherSchool = "Pip goes to Brightwood Elementary now.";
const fullName = "Pip met Emma Testperson at the park.";
const clean = "Pip peeked out of the cave. The night was so dark.";
const sentinels = ["Testville", "Elementary", "Testperson", "Brightwood"];

const flags = () => db.select().from(moderationFlag);
const piFlag = async () =>
  (await db.select().from(moderationFlag).where(and(eq(moderationFlag.category, "personal_info"), eq(moderationFlag.status, "open"))))[0];
const bookRow = async () => (await db.select().from(book).where(eq(book.id, ids.bookA)))[0];
const auditRows = () => db.select().from(auditLog);
const auditCount = async () => (await auditRows()).length;

/** The keep the Preview sends for the child's page, at the revision the release check reports. */
async function keepChildPage(actor: Actor = parentAPin): Promise<void> {
  const check = await checkBookForRelease(as(parentAPin), ids.bookA, "book.approve");
  const spot = check.personalInfo.find((s) => s.pageId === ids.childPage);
  if (spot?.revision === null || spot === undefined) throw new Error("no keepable spot on the child's page");
  await keepForPrivatePrint(as(actor), { bookId: ids.bookA, field: "page_text", pageId: ids.childPage, revision: spot.revision });
}

async function refusal(run: () => Promise<unknown>): Promise<string | null> {
  try {
    await run();
    return null;
  } catch (error) {
    if (error instanceof KeepNotAllowedError) return error.reason;
    throw error;
  }
}

async function expectDenied(run: () => Promise<unknown>, reason: string) {
  const before = await auditCount();
  const flagsBefore = JSON.stringify(await flags());
  const error = await run().then(
    () => null,
    (e: unknown) => e,
  );
  expect(error).toBeInstanceOf(AccessDeniedError);
  expect((error as AccessDeniedError).reason).toBe(reason);
  // Only the denial is audited; no flag changes.
  expect(await auditCount()).toBe(before + 1);
  expect(JSON.stringify(await flags())).toBe(flagsBefore);
}

beforeAll(async () => {
  ({ db, bucket, dispose } = await localD1());
  await seed(db);
  await grant(db, ids.famA, ["share_links", "gallery"], ids.parentA);
});

afterAll(async () => {
  await dispose();
});

beforeEach(async () => {
  await db.delete(moderationFlag);
  await db.delete(auditLog);
  await db.delete(cover);
  await db.update(page).set({ text: "Synthetic child text", textUpdatedAt: null }).where(eq(page.id, ids.childPage));
  await db.update(page).set({ text: "Synthetic adult text", textUpdatedAt: null }).where(eq(page.id, ids.coAuthorPage));
  await db
    .update(book)
    .set({ status: "draft", title: "Synthetic Book A", titleUpdatedAt: null, reviewHold: null, reviewHoldAt: null, reviewHoldBy: null, reviewHoldTwoReviewers: false })
    .where(eq(book.id, ids.bookA));
  // The child writes a school name on their page: an open personal-info flag.
  await updatePageText(as(actors.childA), ids.childPage, school);
});

describe("keepForPrivatePrint: allowed", () => {
  it("lets the family's parent with the grown-up PIN keep it, for a private print only", async () => {
    expect((await checkBookForRelease(as(parentAPin), ids.bookA, "book.approve")).cleared).toBe(false);
    await keepChildPage();

    // The flag stays open, with the keep on it.
    expect(await piFlag()).toMatchObject({ status: "open", keptForPrintBy: ids.parentA, decision: null });

    const print = await checkBookForRelease(as(parentAPin), ids.bookA, "book.approve");
    expect(print).toMatchObject({ kind: "private_print", cleared: true, otherReview: false });
    expect(print.personalInfo).toEqual([expect.objectContaining({ field: "page_text", pageId: ids.childPage, keptForPrivatePrint: true })]);
    expect((await approve(as(parentAPin), ids.bookA)).status).toBe("approved");

    // Never for share links or the gallery.
    for (const action of ["book.createShareLink", "book.publishToGallery"] as const) {
      const check = await checkBookForRelease(as(parentAPin), ids.bookA, action);
      expect(check, action).toMatchObject({ kind: "public", cleared: false });
      expect(check.personalInfo[0], action).toMatchObject({ keptForPrivatePrint: true });
    }
    // The public checks' re-scan doesn't undo the print approval.
    expect((await bookRow())?.status).toBe("approved");
    // Staff still see it, marked as kept.
    expect((await listReviewQueue(as(staff1))).flags).toMatchObject([{ category: "personal_info", keptForPrivatePrint: true }]);
  });

  it("writes one audit row: parent, flag, category, field, time, and never the text", async () => {
    const before = Date.now();
    await keepChildPage();
    const flag = await piFlag();
    const rows = (await auditRows()).filter((r) => r.action === "storyText.keepForPrivatePrint");
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      familyId: ids.famA,
      actorType: "parent",
      actorId: ids.parentA,
      resourceType: "moderation_flag",
      resourceId: flag?.id,
      metadata: { bookId: ids.bookA, category: "personal_info", field: "page_text", pageId: ids.childPage, revision: expect.any(Number) },
    });
    expect(rows[0]?.occurredAt.getTime()).toBeGreaterThanOrEqual(before - 1);
    const stored = JSON.stringify([await auditRows(), await flags()]);
    for (const word of sentinels) expect(stored).not.toContain(word);
  });

  it("keeps a book-level field too (the dedication)", async () => {
    await db.insert(cover).values({ bookId: ids.bookA, title: "Pip" });
    await updatePageText(as(actors.childA), ids.childPage, clean);
    // The page's flag was never kept and stays open (only a reviewer closes it); approve it out of the way.
    const pageFlag = await piFlag();
    await db.update(moderationFlag).set({ status: "resolved", resolvedBy: "staff:staff-1", resolvedAt: new Date() }).where(eq(moderationFlag.id, pageFlag!.id));
    await db.update(cover).set({ dedication: "For Emma Testperson", dedicationUpdatedAt: new Date(1_700_000_000_000) }).where(eq(cover.bookId, ids.bookA));
    const check = await checkBookForRelease(as(parentAPin), ids.bookA, "book.approve");
    const spot = check.personalInfo.find((s) => s.field === "dedication");
    expect(spot).toMatchObject({ pageId: null, revision: 1_700_000_000_000, keepable: true });
    await keepForPrivatePrint(as(parentAPin), { bookId: ids.bookA, field: "dedication", pageId: null, revision: 1_700_000_000_000 });
    expect((await checkBookForRelease(as(parentAPin), ids.bookA, "book.approve")).cleared).toBe(true);
  });
});

describe("keepForPrivatePrint: denied", () => {
  it("without the grown-up PIN", async () => {
    await expectDenied(() => keepForPrivatePrint(as(actors.parentA), { bookId: ids.bookA, field: "page_text", pageId: ids.childPage, revision: 0 }), "grown_up_pin_required");
  });

  it("for the child who wrote it, and a sibling", async () => {
    await expectDenied(() => keepForPrivatePrint(as(actors.childA), { bookId: ids.bookA, field: "page_text", pageId: ids.childPage, revision: 0 }), "child_not_allowed");
    await expectDenied(() => keepForPrivatePrint(as(actors.siblingA), { bookId: ids.bookA, field: "page_text", pageId: ids.childPage, revision: 0 }), "child_not_allowed");
  });

  it("for an invited co-author, even with their own PIN", async () => {
    await expectDenied(() => keepForPrivatePrint(as(coAuthorBPin), { bookId: ids.bookA, field: "page_text", pageId: ids.childPage, revision: 0 }), "co_author_not_allowed");
  });

  it("for another family's parent and child", async () => {
    await expectDenied(() => keepForPrivatePrint(as(parentCPin), { bookId: ids.bookA, field: "page_text", pageId: ids.childPage, revision: 0 }), "outside_family");
    await expectDenied(() => keepForPrivatePrint(as(childB), { bookId: ids.bookA, field: "page_text", pageId: ids.childPage, revision: 0 }), "outside_family");
  });

  it("for staff (a reviewer approves instead)", async () => {
    await expectDenied(() => keepForPrivatePrint(as(staff1), { bookId: ids.bookA, field: "page_text", pageId: ids.childPage, revision: 0 }), "staff_not_allowed");
  });

  it("for a missing book, or a page of another book (no probing)", async () => {
    await expectDenied(() => keepForPrivatePrint(as(parentAPin), { bookId: "no-such-book", field: "page_text", pageId: ids.childPage, revision: 0 }), "not_found");
    await expectDenied(() => keepForPrivatePrint(as(parentAPin), { bookId: ids.bookA2, field: "page_text", pageId: ids.childPage, revision: 0 }), "not_found");
  });

  it("rejects bad input before anything else", async () => {
    const bad: unknown[] = [
      { bookId: ids.bookA, field: "page_text", pageId: null, revision: 0 },
      { bookId: ids.bookA, field: "book_title", pageId: ids.childPage, revision: 0 },
      { bookId: ids.bookA, field: "nickname", pageId: null, revision: 0 },
      { bookId: ids.bookA, field: "page_text", pageId: ids.childPage, revision: -1 },
      { bookId: ids.bookA, field: "page_text", pageId: ids.childPage, revision: 0, category: "grooming" },
    ];
    for (const input of bad) {
      await expect(keepForPrivatePrint(as(parentAPin), input as KeepForPrivatePrintInput)).rejects.toBeInstanceOf(InvalidInputError);
    }
  });
});

describe("keepForPrivatePrint: only personal information, never under staff review", () => {
  async function flagChildPage(category: "personal_info" | "profanity" | "grooming" | "self_harm" | "sexual_content" | "violence" | "hate", extra: Partial<typeof moderationFlag.$inferInsert> = {}) {
    await db.delete(moderationFlag);
    await db.insert(moderationFlag).values({ id: "flag-k", familyId: ids.famA, bookId: ids.bookA, pageId: ids.childPage, source: "text_filter", category, field: "page_text", ...extra });
  }
  const keep = () => keepForPrivatePrint(as(parentAPin), { bookId: ids.bookA, field: "page_text", pageId: ids.childPage, revision: 0 });

  it("has nothing to keep for a staff-only category (no personal-info flag on the field)", async () => {
    for (const category of ["profanity", "grooming", "self_harm", "sexual_content", "violence", "hate"] as const) {
      await flagChildPage(category);
      expect(await refusal(keep), category).toBe("no_flag");
      expect((await flags())[0]?.keptForPrintBy, category).toBeNull();
    }
  });

  it("refuses an escalated flag, or one a reviewer asked to change", async () => {
    await flagChildPage("personal_info", { decision: "escalated", escalatedBy: "staff-1", escalatedAt: new Date() });
    expect(await refusal(keep)).toBe("staff_review");
    await flagChildPage("personal_info", { decision: "change_requested", decidedAt: new Date() });
    expect(await refusal(keep)).toBe("staff_review");
  });

  it("refuses while a staff review hold is on the book", async () => {
    await flagChildPage("personal_info");
    for (const hold of ["blocked", "needs_review"] as const) {
      await db.update(book).set({ reviewHold: hold, reviewHoldBy: "staff-1", reviewHoldAt: new Date() }).where(eq(book.id, ids.bookA));
      expect(await refusal(keep), hold).toBe("review_hold");
    }
  });

  it("refuses a suggestion (its words aren't stored)", async () => {
    await db.delete(moderationFlag);
    await db.insert(moderationFlag).values({ id: "flag-s", familyId: ids.famA, bookId: ids.bookA, pageId: ids.childPage, source: "text_filter", category: "personal_info", field: "suggestion" });
    expect(await refusal(() => keepForPrivatePrint(as(parentAPin), { bookId: ids.bookA, field: "suggestion", pageId: ids.childPage, revision: 0 }))).toBe("not_for_this_category");
  });

  it("refuses a field with no open flag", async () => {
    expect(await refusal(() => keepForPrivatePrint(as(parentAPin), { bookId: ids.bookA, field: "book_title", pageId: null, revision: 0 }))).toBe("no_flag");
  });

  it("writes no audit row and no keep when refused", async () => {
    await flagChildPage("personal_info", { decision: "escalated", escalatedBy: "staff-1" });
    expect(await refusal(keep)).toBe("staff_review");
    expect(await auditCount()).toBe(0);
  });

  it("a reviewer's later decision or hold overrides a keep", async () => {
    await keepChildPage();
    expect((await checkBookForRelease(as(parentAPin), ids.bookA, "book.approve")).cleared).toBe(true);
    const flag = await piFlag();
    await decideReviewItem(as(staff1), { kind: "flag", flagId: flag!.id, decision: "escalate", reasonCode: "second_opinion" });
    expect((await checkBookForRelease(as(parentAPin), ids.bookA, "book.approve")).cleared).toBe(false);
    await expect(approve(as(parentAPin), ids.bookA)).rejects.toBeInstanceOf(BookNeedsReviewError);
  });
});

describe("keepForPrivatePrint: holds only while the field's words are unchanged", () => {
  it("refuses a keep for words that changed since the parent looked", async () => {
    const check = await checkBookForRelease(as(parentAPin), ids.bookA, "book.approve");
    const seen = check.personalInfo[0]!.revision!;
    await updatePageText(as(actors.childA), ids.childPage, otherSchool);
    expect(await refusal(() => keepForPrivatePrint(as(parentAPin), { bookId: ids.bookA, field: "page_text", pageId: ids.childPage, revision: seen }))).toBe("content_changed");
    expect((await piFlag())?.keptForPrintBy).toBeNull();
  });

  it("re-raises the flag when the field's words change, and sends an approved book back to review", async () => {
    await keepChildPage();
    await approve(as(parentAPin), ids.bookA);
    // Saving the same words again keeps it.
    await updatePageText(as(actors.childA), ids.childPage, school);
    expect((await checkBookForRelease(as(parentAPin), ids.bookA, "book.approve")).cleared).toBe(true);
    expect((await bookRow())?.status).toBe("approved");

    // New personal information in the field: the keep lapses.
    await new Promise((r) => setTimeout(r, 5));
    await updatePageText(as(actors.childA), ids.childPage, fullName);
    expect(await piFlag()).toMatchObject({ status: "open", keptForPrintBy: null, keptForPrintAt: null, keptForPrintRevision: null });
    expect((await bookRow())?.status).toBe("review");
    const check = await checkBookForRelease(as(parentAPin), ids.bookA, "book.approve");
    expect(check).toMatchObject({ cleared: false });
    expect(check.personalInfo[0]).toMatchObject({ keptForPrivatePrint: false, keepable: true });
  });

  it("revokes the print approval when the kept words are replaced with clean ones (Codex, PR #53)", async () => {
    await keepChildPage();
    await approve(as(parentAPin), ids.bookA);
    await new Promise((r) => setTimeout(r, 5));
    await updatePageText(as(actors.childA), ids.childPage, clean);
    // Personal information never clears itself: the flag is open again, unkept, and the approval is gone.
    expect(await piFlag()).toMatchObject({ status: "open", keptForPrintRevision: null });
    expect((await bookRow())?.status).toBe("review");
    expect((await checkBookForRelease(as(parentAPin), ids.bookA, "book.approve")).cleared).toBe(false);
  });

  it("revokes the print approval when a reviewer escalates or asks to change a kept flag (Codex, PR #53)", async () => {
    for (const decision of ["escalate", "request_change"] as const) {
      await db.delete(moderationFlag);
      await db.update(book).set({ status: "draft" }).where(eq(book.id, ids.bookA));
      await updatePageText(as(actors.childA), ids.childPage, decision === "escalate" ? school : otherSchool);
      await keepChildPage();
      await approve(as(parentAPin), ids.bookA);
      const flag = await piFlag();
      const input: ReviewDecisionInput =
        decision === "escalate"
          ? { kind: "flag", flagId: flag!.id, decision, reasonCode: "second_opinion" }
          : { kind: "flag", flagId: flag!.id, decision, reasonCode: "remove_personal_info" };
      await decideReviewItem(as(staff1), input);
      expect((await bookRow())?.status, decision).toBe("review");
    }
  });

  it("lapses on a book-title change too", async () => {
    await updatePageText(as(actors.childA), ids.childPage, clean);
    await db.delete(moderationFlag);
    await updateBookTitle(as(parentAPin), ids.bookA, "Pip at Testville Elementary");
    const spot = (await checkBookForRelease(as(parentAPin), ids.bookA, "book.approve")).personalInfo[0]!;
    await keepForPrivatePrint(as(parentAPin), { bookId: ids.bookA, field: "book_title", pageId: null, revision: spot.revision! });
    expect((await checkBookForRelease(as(parentAPin), ids.bookA, "book.approve")).cleared).toBe(true);
    await new Promise((r) => setTimeout(r, 5));
    await updateBookTitle(as(parentAPin), ids.bookA, "Pip at Brightwood Elementary");
    expect((await checkBookForRelease(as(parentAPin), ids.bookA, "book.approve")).cleared).toBe(false);
  });
});
