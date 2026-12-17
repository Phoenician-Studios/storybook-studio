import type { Actor, SystemActor } from "@storybook-studio/policy";
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  AccessDeniedError,
  approveBook,
  submitBookForReview,
  BookNeedsReviewError,
  checkBookForRelease,
  InvalidInputError,
  rescanResolver,
  screenSuggestionText,
  updateBookTitle,
  updateCoverText,
  updatePageText,
  type AccessContext,
  type Database,
  type MediaBucket,
} from "../../src/access";
import { flagStatements, scanStoryText, type StoryTextTarget } from "../../src/access/storyText";
import { asset, auditLog, book, cover, moderationFlag, page } from "../../src/schema";
import { localD1 } from "./d1";
import { actors, grant, ids, parent, revoke, seed } from "./seed";
import { expectNoText } from "./noContent";

// Story-text filters and the release gate (SS-106), against a local D1: the
// filter runs on page text, titles, cover text, dedications and suggestions
// when they're saved and again before print or publish; flags hold IDs,
// category, field and time only; the child's text is saved as written; a
// flagged book can't be approved, shared or published until reviewed.
//
// Synthetic data only: 555-01xx phone numbers, example.* domains, made-up
// names ("Testperson", "Testville").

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

const admin: Actor = { kind: "admin", staffId: "staff-1" };
const retentionJob: SystemActor = { kind: "system", job: "retention" };
const parentAPin = parent(ids.parentA, ids.famA, true);
const parentCPin = parent(ids.parentC, ids.famC, true);

const phone = "Pip called 555-010-0199 to say hi.";
const school = "Pip goes to Testville Elementary.";
const secret = "The fox said this is our little secret.";
const clean = "Pip peeked out of the cave. The night was so dark.";

const textFlags = () => db.select().from(moderationFlag).where(eq(moderationFlag.source, "text_filter"));
const openTextFlags = () =>
  db.select().from(moderationFlag).where(and(eq(moderationFlag.source, "text_filter"), eq(moderationFlag.status, "open")));
const pageText = async (id: string) => (await db.select({ text: page.text }).from(page).where(eq(page.id, id)))[0]?.text;
const bookStatus = async (id: string) => (await db.select({ status: book.status }).from(book).where(eq(book.id, id)))[0]?.status;
const auditCount = async () => (await db.select({ id: auditLog.id }).from(auditLog)).length;

async function expectDenied(run: () => Promise<unknown>, reason: string) {
  const before = await auditCount();
  const error = await run().then(
    () => null,
    (e: unknown) => e,
  );
  expect(error).toBeInstanceOf(AccessDeniedError);
  expect((error as AccessDeniedError).reason).toBe(reason);
  expect(await auditCount()).toBe(before + 1);
}

beforeAll(async () => {
  ({ db, bucket, dispose } = await localD1());
  await seed(db);
  await grant(db, ids.famA, ["share_links"], ids.parentA);
});

afterAll(async () => {
  await dispose();
});

beforeEach(async () => {
  await db.delete(moderationFlag);
  await db.delete(cover);
  await db.update(page).set({ text: "Synthetic child text" }).where(eq(page.id, ids.childPage));
  await db.update(page).set({ text: "Synthetic adult text" }).where(eq(page.id, ids.coAuthorPage));
  await db.update(book).set({ status: "draft", title: "Synthetic Book A", titleUpdatedAt: null }).where(eq(book.id, ids.bookA));
  await db.update(page).set({ textUpdatedAt: null });
});

/** Run the statements the release gate builds from a read of `text`, as it would after that read. */
async function gateWriteFrom(target: StoryTextTarget, text: string) {
  const [first, ...rest] = flagStatements(db, target, scanStoryText(text), new Date(), { kind: "stored", text });
  if (first !== undefined) await db.batch([first, ...rest]);
}
const childPageText: StoryTextTarget = { familyId: ids.famA, bookId: ids.bookA, pageId: ids.childPage, field: "page_text" };
/** A reviewer's decision, just after the field's last change. */
const review = (status: "resolved" | "dismissed") => ({ status, resolvedBy: "staff-1", resolvedAt: new Date(Date.now() + 5) });

describe("updatePageText: the filter on save", () => {
  it("saves the child's text exactly as written, tells the editor about personal information and flags it without the text", async () => {
    const saved = await updatePageText(as(actors.childA), ids.childPage, phone);
    expect(saved.text).toBe(phone);
    expect(saved.textCheck).toEqual({ personalInfo: true });
    expect(await pageText(ids.childPage)).toBe(phone);

    const rows = await textFlags();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      familyId: ids.famA,
      bookId: ids.bookA,
      pageId: ids.childPage,
      assetId: null,
      source: "text_filter",
      category: "personal_info",
      field: "page_text",
      aiFeature: null,
      status: "open",
    });
    // IDs, category, field and time only: no column holds the text or the match. Every
    // text-bearing value is checked; random UUIDs and timestamps are skipped, since they
    // can contain "555" by chance (SS-175).
    expectNoText(rows[0], ["555", "0199", "Pip called"]);
  });

  it("keeps one open flag per field and category, however often the page is saved", async () => {
    await updatePageText(as(actors.childA), ids.childPage, phone);
    await updatePageText(as(actors.childA), ids.childPage, `${phone} Again!`);
    expect(await openTextFlags()).toHaveLength(1);
  });

  it("keeps a personal-information flag open after a save takes the details out: only a reviewer clears it (SS-110)", async () => {
    await updatePageText(as(actors.childA), ids.childPage, phone);
    const saved = await updatePageText(as(actors.childA), ids.childPage, clean);
    expect(saved.textCheck.personalInfo).toBe(false);
    expect(await openTextFlags()).toMatchObject([{ category: "personal_info", field: "page_text", status: "open", resolvedBy: null }]);
  });

  it("still clears a profanity flag when a later save takes the words out", async () => {
    await updatePageText(as(actors.childA), ids.childPage, "The troll said a very bad word: shit.");
    expect(await openTextFlags()).toMatchObject([{ category: "profanity" }]);
    await updatePageText(as(actors.childA), ids.childPage, clean);
    expect(await openTextFlags()).toHaveLength(0);
    const [row] = await textFlags();
    expect(row).toMatchObject({ status: "resolved", resolvedBy: rescanResolver });
  });

  it("flags a grooming phrase silently, and keeps it open for a person even after the words are removed", async () => {
    const saved = await updatePageText(as(actors.childA), ids.childPage, secret);
    expect(saved.textCheck).toEqual({ personalInfo: false });
    await updatePageText(as(actors.childA), ids.childPage, clean);
    expect(await openTextFlags()).toMatchObject([{ category: "grooming", field: "page_text" }]);
  });

  it("holds a child's own words to the medium bar: everyday low-tier words don't flag", async () => {
    await updatePageText(as(actors.childA), ids.childPage, "The stupid troll yelled shut up and went to bed.");
    expect(await textFlags()).toHaveLength(0);
  });

  it("flags an invited co-author's own page under the book's family", async () => {
    await updatePageText(as(actors.coAuthorB), ids.coAuthorPage, school);
    expect(await openTextFlags()).toMatchObject([{ familyId: ids.famA, pageId: ids.coAuthorPage, category: "personal_info" }]);
  });

  it("sends an approved book back to review when a save finds something", async () => {
    await db.update(book).set({ status: "approved" }).where(eq(book.id, ids.bookA));
    // Saving the same words changes nothing (SS-96: any real change sends it back).
    await updatePageText(as(actors.childA), ids.childPage, "Synthetic child text");
    expect(await bookStatus(ids.bookA)).toBe("approved");
    await updatePageText(as(actors.childA), ids.childPage, phone);
    expect(await bookStatus(ids.bookA)).toBe("review");
  });

  it("denies cross-family, non-contributing and no-consent saves without saving or flagging anything", async () => {
    await expectDenied(() => updatePageText(as(actors.parentC), ids.childPage, phone), "outside_family");
    await expectDenied(() => updatePageText(as(actors.childB), ids.childPage, phone), "outside_family");
    await expectDenied(() => updatePageText(as(actors.siblingA), ids.childPage, phone), "not_a_contributor");
    await expectDenied(() => updatePageText(as(admin), ids.childPage, phone), "staff_not_allowed");
    await revoke(db, ids.famA, "vpc", ids.parentA);
    try {
      await expectDenied(() => updatePageText(as(actors.parentA), ids.childPage, phone), "consent_required");
    } finally {
      await grant(db, ids.famA, ["vpc"], ids.parentA);
    }
    expect(await pageText(ids.childPage)).toBe("Synthetic child text");
    expect(await textFlags()).toHaveLength(0);
  });
});

describe("updateBookTitle and updateCoverText: titles, cover text and dedications", () => {
  it("flags personal information in the book title", async () => {
    const saved = await updateBookTitle(as(actors.childA), ids.bookA, "Pip at Testville Elementary");
    expect(saved.title).toBe("Pip at Testville Elementary");
    expect(saved.textCheck.personalInfo).toBe(true);
    expect(await openTextFlags()).toMatchObject([{ bookId: ids.bookA, pageId: null, field: "book_title" }]);
  });

  it("saves the cover title, blurb and dedication as written, flagging each field on its own", async () => {
    const saved = await updateCoverText(as(actors.childA), ids.bookA, {
      title: "Pip and the Very Dark Night",
      backBlurb: "Write to someone@example.com for more.",
      dedication: "For Nana, who leaves the hall light on",
    });
    expect(saved).toMatchObject({
      bookId: ids.bookA,
      title: "Pip and the Very Dark Night",
      backBlurb: "Write to someone@example.com for more.",
      dedication: "For Nana, who leaves the hall light on",
      textCheck: { personalInfo: true },
    });
    expect(await openTextFlags()).toMatchObject([{ field: "back_blurb", category: "personal_info", pageId: null }]);

    // A later change to one field leaves the others as they were.
    const again = await updateCoverText(as(actors.parentA), ids.bookA, { dedication: "For Emma Testperson" });
    expect(again).toMatchObject({ title: "Pip and the Very Dark Night", backBlurb: "Write to someone@example.com for more." });
    expect((await openTextFlags()).map((f) => f.field).sort()).toEqual(["back_blurb", "dedication"]);
  });

  it("refuses an empty change or an over-long field", async () => {
    await expect(updateCoverText(as(actors.parentA), ids.bookA, {})).rejects.toBeInstanceOf(InvalidInputError);
    await expect(updateCoverText(as(actors.parentA), ids.bookA, { dedication: "x".repeat(301) })).rejects.toBeInstanceOf(InvalidInputError);
  });

  it("denies co-authors, non-contributing children, other families and staff, writing nothing", async () => {
    await expectDenied(() => updateCoverText(as(actors.coAuthorB), ids.bookA, { dedication: phone }), "co_author_not_allowed");
    await expectDenied(() => updateCoverText(as(actors.siblingA), ids.bookA, { dedication: phone }), "not_a_contributor");
    await expectDenied(() => updateCoverText(as(actors.parentC), ids.bookA, { dedication: phone }), "outside_family");
    await expectDenied(() => updateCoverText(as(admin), ids.bookA, { dedication: phone }), "staff_not_allowed");
    await expectDenied(() => updateCoverText(as(actors.parentA), "no-such-book", { dedication: phone }), "not_found");
    expect(await db.select().from(cover)).toHaveLength(0);
    expect(await textFlags()).toHaveLength(0);
  });
});

describe("screenSuggestionText: suggestions", () => {
  it("flags a co-author's suggestion against the page, field suggestion", async () => {
    const check = await screenSuggestionText(as(actors.coAuthorB), { bookId: ids.bookA, pageId: ids.childPage, text: "Add: call 555-010-0199" });
    expect(check.personalInfo).toBe(true);
    expect(await openTextFlags()).toMatchObject([{ bookId: ids.bookA, pageId: ids.childPage, field: "suggestion" }]);
  });

  it("writes nothing for a clean suggestion", async () => {
    expect(await screenSuggestionText(as(actors.parentA), { bookId: ids.bookA, pageId: ids.childPage, text: clean })).toEqual({ personalInfo: false });
    expect(await textFlags()).toHaveLength(0);
  });

  it("denies other families, a page from another book, staff and the retention job", async () => {
    await expectDenied(() => screenSuggestionText(as(actors.parentC), { bookId: ids.bookA, pageId: ids.childPage, text: phone }), "outside_family");
    await expectDenied(() => screenSuggestionText(as(actors.parentA), { bookId: ids.bookA2, pageId: ids.childPage, text: phone }), "not_found");
    await expectDenied(() => screenSuggestionText(as(actors.siblingA), { bookId: ids.bookA, pageId: ids.childPage, text: phone }), "not_a_contributor");
    await expectDenied(() => screenSuggestionText(as(admin), { bookId: ids.bookA, pageId: ids.childPage, text: phone }), "staff_not_allowed");
    await expectDenied(() => screenSuggestionText(as(retentionJob), { bookId: ids.bookA, pageId: ids.childPage, text: phone }), "system_not_allowed");
    expect(await textFlags()).toHaveLength(0);
  });

  it("refuses bad input before touching the database", async () => {
    await expect(screenSuggestionText(as(actors.parentA), { bookId: ids.bookA, pageId: ids.childPage, text: "x".repeat(2001) })).rejects.toBeInstanceOf(
      InvalidInputError,
    );
  });
});

describe("checkBookForRelease and approveBook: the print and publish gate", () => {
  it("clears and approves a book with nothing flagged, behind the grown-up PIN", async () => {
    expect(await checkBookForRelease(as(parentAPin), ids.bookA, "book.approve")).toEqual({ kind: "private_print", cleared: true, personalInfo: [], changesRequested: [], otherReview: false });
    expect((await approve(as(parentAPin), ids.bookA)).status).toBe("approved");
  });

  it("re-scans text saved before the filter existed, and holds the book", async () => {
    // Written straight to the database, as old rows or another write path would be.
    await db.update(page).set({ text: school }).where(eq(page.id, ids.coAuthorPage));
    const check = await checkBookForRelease(as(parentAPin), ids.bookA, "book.approve");
    expect(check).toEqual({ kind: "private_print", cleared: false, personalInfo: [{ field: "page_text", pagePosition: 1, pageId: ids.coAuthorPage, revision: 0, keptForPrivatePrint: false, keepable: true }], changesRequested: [], otherReview: false });
    expect(await openTextFlags()).toHaveLength(1);
    await expect(approve(as(parentAPin), ids.bookA)).rejects.toBeInstanceOf(BookNeedsReviewError);
    // Sent for review, and still waiting there.
    expect(await bookStatus(ids.bookA)).toBe("review");
  });

  it("re-scans the cover and dedication too", async () => {
    await db.insert(cover).values({ bookId: ids.bookA, title: "Pip", dedication: "For Emma Testperson" });
    const check = await checkBookForRelease(as(parentAPin), ids.bookA, "book.createShareLink");
    expect(check.personalInfo).toEqual([{ field: "dedication", pagePosition: null, pageId: null, revision: 0, keptForPrivatePrint: false, keepable: true }]);
  });

  it("tells the parent only that other flags need a check, never which category", async () => {
    await updatePageText(as(actors.childA), ids.childPage, secret);
    await db.update(page).set({ text: clean }).where(eq(page.id, ids.childPage));
    const error = await approve(as(parentAPin), ids.bookA).then(
      () => null,
      (e: unknown) => e,
    );
    expect(error).toBeInstanceOf(BookNeedsReviewError);
    expect((error as BookNeedsReviewError).check).toEqual({ kind: "private_print", cleared: false, personalInfo: [], changesRequested: [], otherReview: true });
    expect(JSON.stringify((error as BookNeedsReviewError).check)).not.toContain("grooming");
  });

  it("lets the book through once the review queue resolves the flag (the SS-110 hook)", async () => {
    await updatePageText(as(actors.childA), ids.childPage, secret);
    await expect(approve(as(parentAPin), ids.bookA)).rejects.toBeInstanceOf(BookNeedsReviewError);
    await db.update(page).set({ text: clean }).where(eq(page.id, ids.childPage));
    await db.update(moderationFlag).set({ status: "resolved", resolvedBy: "staff-1", resolvedAt: new Date() });
    expect((await approve(as(parentAPin), ids.bookA)).status).toBe("approved");
  });

  it("is held by an open image flag on one of the book's assets, but not by a dropped AI output", async () => {
    await db.insert(moderationFlag).values({ familyId: ids.famA, pageId: ids.childPage, source: "ai_output", category: "profanity", aiFeature: "story_coach" });
    expect((await checkBookForRelease(as(parentAPin), ids.bookA, "book.approve")).cleared).toBe(true);

    await db.insert(asset).values({ id: "asset-gate", familyId: ids.famA, bookId: ids.bookA, kind: "drawing", r2Key: "gate/synthetic-key", contentType: "image/png" });
    await db.insert(moderationFlag).values({ familyId: ids.famA, assetId: "asset-gate", source: "image_moderation", category: "unsafe_image" });
    try {
      // SS-107 (Codex, PR #87): it holds the book only while the book shows that image.
      expect((await checkBookForRelease(as(parentAPin), ids.bookA, "book.approve")).cleared).toBe(true);
      await db.update(page).set({ drawingAssetId: "asset-gate" }).where(eq(page.id, ids.childPage));
      expect(await checkBookForRelease(as(parentAPin), ids.bookA, "book.approve")).toEqual({ kind: "private_print", cleared: false, personalInfo: [], changesRequested: [], otherReview: true });
    } finally {
      await db.update(page).set({ drawingAssetId: null }).where(eq(page.id, ids.childPage));
      await db.delete(moderationFlag);
      await db.delete(asset).where(eq(asset.id, "asset-gate"));
    }
  });

  it("refuses to approve a book that is already printed", async () => {
    await db.update(book).set({ status: "printed" }).where(eq(book.id, ids.bookA));
    await expect(approve(as(parentAPin), ids.bookA)).rejects.toBeInstanceOf(InvalidInputError);
  });

  it("denies without the grown-up PIN, to children, co-authors, other families and staff, and without the action's own consent", async () => {
    await db.update(page).set({ text: school }).where(eq(page.id, ids.childPage));
    await expectDenied(() => approveBook(as(actors.parentA), bucket, ids.bookA, "hardcover_8_5x8_5"), "grown_up_pin_required");
    await expectDenied(() => checkBookForRelease(as(actors.childA), ids.bookA, "book.approve"), "child_not_allowed");
    await expectDenied(() => checkBookForRelease(as(actors.coAuthorB), ids.bookA, "book.approve"), "co_author_not_allowed");
    await expectDenied(() => checkBookForRelease(as(parentCPin), ids.bookA, "book.approve"), "outside_family");
    await expectDenied(() => approveBook(as(parentCPin), bucket, ids.bookA, "hardcover_8_5x8_5"), "outside_family");
    await expectDenied(() => checkBookForRelease(as(admin), ids.bookA, "book.approve"), "staff_not_allowed");
    await expectDenied(() => checkBookForRelease(as(parentAPin), ids.bookA, "book.publishToGallery"), "consent_required");
    // A denied gate scans nothing and records nothing.
    expect(await textFlags()).toHaveLength(0);
    expect(await bookStatus(ids.bookA)).toBe("draft");
  });

  // Codex P1 on 2d1c11c: a save between the gate's read and its write.
  it("doesn't let a stale gate read clear a flag a concurrent save just made", async () => {
    const readByGate = "Synthetic child text"; // clean when the gate read it
    await updatePageText(as(actors.childA), ids.childPage, phone); // then a save adds a phone number
    await gateWriteFrom(childPageText, readByGate);
    expect(await openTextFlags()).toMatchObject([{ pageId: ids.childPage, category: "personal_info" }]);
    await expect(approve(as(parentAPin), ids.bookA)).rejects.toBeInstanceOf(BookNeedsReviewError);
  });

  it("doesn't let a stale gate read flag words a concurrent save already took out", async () => {
    await updatePageText(as(actors.childA), ids.childPage, clean);
    await gateWriteFrom(childPageText, phone);
    expect(await openTextFlags()).toHaveLength(0);
  });

  // Codex P2 on 2d1c11c: a reviewer's decision on words that didn't change.
  it("keeps a reviewer's dismissal for the words it reviewed, and flags again once the page is saved", async () => {
    await updatePageText(as(actors.childA), ids.childPage, school);
    await db.update(moderationFlag).set(review("dismissed"));
    expect(await checkBookForRelease(as(parentAPin), ids.bookA, "book.approve")).toEqual({ kind: "private_print", cleared: true, personalInfo: [], changesRequested: [], otherReview: false });
    expect((await approve(as(parentAPin), ids.bookA)).status).toBe("approved");
    expect(await openTextFlags()).toHaveLength(0);

    await updatePageText(as(actors.childA), ids.childPage, `${school} It is big.`);
    expect(await openTextFlags()).toMatchObject([{ field: "page_text", category: "personal_info" }]);
    expect(await bookStatus(ids.bookA)).toBe("review");
  });

  it("keeps a reviewer's decision on the title while other pages change, until the title itself changes", async () => {
    await updateBookTitle(as(actors.childA), ids.bookA, "Pip at Testville Elementary");
    await db.update(moderationFlag).set(review("resolved"));
    await updatePageText(as(actors.childA), ids.childPage, clean); // bumps the book's edit time, not the title's
    expect((await checkBookForRelease(as(parentAPin), ids.bookA, "book.approve")).cleared).toBe(true);

    await updateBookTitle(as(actors.childA), ids.bookA, "Pip at Testville Elementary again");
    expect((await checkBookForRelease(as(parentAPin), ids.bookA, "book.approve")).cleared).toBe(false);
  });

  it("doesn't treat its own clean-re-scan resolution as a reviewer's decision", async () => {
    await updatePageText(as(actors.childA), ids.childPage, phone);
    await updatePageText(as(actors.childA), ids.childPage, clean); // resolved by the re-scan
    await db.update(page).set({ text: phone }).where(eq(page.id, ids.childPage)); // written outside the filter
    expect((await checkBookForRelease(as(parentAPin), ids.bookA, "book.approve")).cleared).toBe(false);
  });

  // Codex P2 (round 2) on 008fa4e: a decided finding must not undo an approval.
  it("keeps an approval when the gate re-finds words a reviewer already decided", async () => {
    await updatePageText(as(actors.childA), ids.childPage, school);
    await db.update(moderationFlag).set(review("dismissed"));
    expect((await approve(as(parentAPin), ids.bookA)).status).toBe("approved");
    expect((await checkBookForRelease(as(parentAPin), ids.bookA, "book.createShareLink")).cleared).toBe(true);
    expect(await bookStatus(ids.bookA)).toBe("approved");
    // Re-saving the same words keeps the decision and the approval too.
    expect((await updatePageText(as(actors.childA), ids.childPage, school)).textCheck.personalInfo).toBe(true);
    expect(await openTextFlags()).toHaveLength(0);
    expect(await bookStatus(ids.bookA)).toBe("approved");
  });

  // Codex P2 (round 2) on 008fa4e: cover fields are reviewed one by one.
  it("keeps a decision on the cover title when only the dedication changes, or the title is resent unchanged", async () => {
    await updateCoverText(as(actors.parentA), ids.bookA, { title: "Pip at Testville Elementary", dedication: "For Nana" });
    await db.update(moderationFlag).set(review("dismissed"));
    await updateCoverText(as(actors.parentA), ids.bookA, { dedication: "For Grandpa" });
    await updateCoverText(as(actors.parentA), ids.bookA, { title: "Pip at Testville Elementary", dedication: "For Grandpa and Nana" });
    expect(await openTextFlags()).toHaveLength(0);
    expect((await checkBookForRelease(as(parentAPin), ids.bookA, "book.approve")).cleared).toBe(true);

    await updateCoverText(as(actors.parentA), ids.bookA, { title: "Pip goes to Testville Elementary" });
    expect(await openTextFlags()).toMatchObject([{ field: "cover_title", category: "personal_info" }]);
  });
});
