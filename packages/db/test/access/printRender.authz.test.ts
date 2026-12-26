import type { Actor, SystemActor } from "@storybook-studio/policy";
import { daysToMs, retentionPeriods } from "@storybook-studio/policy";
import { eq, inArray } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  AccessDeniedError,
  PrintRenderBlockedError,
  deleteChildProfile,
  purgeExpiredPrintFiles,
  recordPrintPreflightFailure,
  savePrintRender,
  startPrintRender,
  type AccessContext,
  type Database,
  type MediaBucket,
  type PrintPictureRule,
} from "../../src/access";
import {
  aiUseLog,
  aiVersion,
  asset,
  auditLog,
  book,
  childProfile,
  contributor,
  cover,
  family,
  mediaDeletion,
  moderationFlag,
  order,
  orderItem,
  page,
  printJob,
} from "../../src/schema";
import { loadPrintBookContent } from "../../src/access/printRender";
import { localD1 } from "./d1";
import { actors, ids, parent, revoke, seed } from "./seed";

// Print rendering (SS-97), against a local D1 and R2: the print job (a system
// actor confined to `printJob.render`) loads an approved book and stores its
// PDFs; the gate (approved, no open flag, no review or legal hold) is
// re-checked on the server when the job starts and when it stores. The
// `print-files` retention rule and the deletions take the PDFs. Synthetic
// bytes only: no real drawings or print files.

let db: Database;
let bucket: MediaBucket;
let dispose: () => Promise<void>;
const as = (actor: Actor): AccessContext => ({ db, actor });
const printer: SystemActor = { kind: "system", job: "print" };
const retention: SystemActor = { kind: "system", job: "retention" };
const admin: Actor = { kind: "admin", staffId: "staff-1" };
const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 7, 7, 7]);
const pdfA = new TextEncoder().encode("%PDF-1.7 synthetic interior");
const pdfB = new TextEncoder().encode("%PDF-1.7 synthetic cover");

const jobA = "00000000-0000-4000-8000-0000000000a1";
const jobB = "00000000-0000-4000-8000-0000000000b1";
const bookB = "book-b";
const famBChild = "contrib-child-b";

const auditCount = async () => (await db.select({ id: auditLog.id }).from(auditLog)).length;
const statusOf = async (id: string) => (await db.select({ s: printJob.status }).from(printJob).where(eq(printJob.id, id)))[0]?.s;
const printFiles = () => db.select().from(asset).where(eq(asset.kind, "print_pdf"));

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

async function expectBlocked(run: () => Promise<unknown>, reason: string) {
  const error = await run().then(
    () => null,
    (e: unknown) => e,
  );
  expect(error).toBeInstanceOf(PrintRenderBlockedError);
  expect((error as PrintRenderBlockedError).reason).toBe(reason);
}

async function drawing(id: string, bookId = ids.bookA, familyId = ids.famA): Promise<string> {
  const r2Key = `media/${crypto.randomUUID()}`;
  await db.insert(asset).values({ id, familyId, bookId, kind: "drawing", status: "ready", r2Key, contentType: "image/png" });
  await bucket.put(r2Key, png.buffer, { httpMetadata: { contentType: "image/png" }, onlyIf: { etagDoesNotMatch: "*" } });
  return r2Key;
}

async function printPdf(id: string, opts: { createdAt?: Date; familyId?: string; bookId?: string } = {}): Promise<string> {
  const r2Key = `media/${crypto.randomUUID()}`;
  await db.insert(asset).values({
    id,
    familyId: opts.familyId ?? ids.famA,
    bookId: opts.bookId ?? ids.bookA,
    kind: "print_pdf",
    status: "ready",
    r2Key,
    contentType: "application/pdf",
    createdAt: opts.createdAt ?? new Date(),
  });
  await bucket.put(r2Key, pdfA.buffer, { httpMetadata: { contentType: "application/pdf" }, onlyIf: { etagDoesNotMatch: "*" } });
  return r2Key;
}

beforeAll(async () => {
  ({ db, bucket, dispose } = await localD1());
  await seed(db);
  await db.insert(book).values({ id: bookB, familyId: ids.famB, title: "Synthetic Book B", mode: "kid" });
  await db.insert(contributor).values({ id: famBChild, bookId: bookB, childProfileId: ids.childB, role: "writer" });
  await db.insert(page).values({ id: "page-b", bookId: bookB, position: 0, text: "Synthetic B text", writerContributorId: famBChild });
  await db.insert(order).values([
    { id: "order-a", familyId: ids.famA, placedByParentUserId: ids.parentA, status: "paid" },
    { id: "order-b", familyId: ids.famB, placedByParentUserId: ids.parentB, status: "paid" },
  ]);
  await db.insert(orderItem).values([
    { id: "item-a", orderId: "order-a", bookId: ids.bookA, product: "hardcover_8_5x8_5", unitPriceCents: 3000 },
    { id: "item-b", orderId: "order-b", bookId: bookB, product: "softcover_8x8", unitPriceCents: 2000 },
  ]);
}, 60_000);

afterAll(async () => {
  await dispose();
});

/** The parent approves the book as it is now: any change to its pages sends it back to review (SS-96). */
const approveAsIs = () => db.update(book).set({ status: "approved" }).where(eq(book.id, ids.bookA));

beforeEach(async () => {
  await db.delete(printJob);
  await db.delete(moderationFlag);
  await db.delete(aiVersion);
  await db.delete(aiUseLog);
  await db.update(page).set({ drawingAssetId: null });
  await db.delete(asset);
  await db.delete(mediaDeletion);
  await db.update(family).set({ legalHold: false });
  await db.update(book).set({ status: "approved", reviewHold: null, originalArtSpread: false });
  await db.insert(printJob).values([
    { id: jobA, orderItemId: "item-a", vendor: "interim" },
    { id: jobB, orderItemId: "item-b", vendor: "interim" },
  ]);
});

describe("startPrintRender", () => {
  it("allowed: the print job claims an approved book's job and loads its pages in order, the drawings as bytes", async () => {
    await drawing("d-child");
    await db.update(page).set({ drawingAssetId: "d-child" }).where(eq(page.id, ids.childPage));
    await approveAsIs();
    const start = await startPrintRender(as(printer), bucket, jobA);
    expect(start.kind).toBe("render");
    if (start.kind !== "render") return;
    const { input } = start;
    expect(input.product).toBe("hardcover_8_5x8_5");
    expect(input.pages.map((p) => p.text)).toEqual(["Synthetic child text", "Synthetic adult text"]);
    expect(input.pages[0]?.picture?.bytes).toEqual(png);
    expect(input.pages[0]?.aiPicture).toBe(false);
    expect(input.pages[1]?.picture).toBeNull();
    // Children by nickname and age band only; a grown-up never by the account name.
    expect(input.authors).toEqual([
      { kind: "child", nickname: "Kid A", ageBand: "5-8" },
      { kind: "grown_up", displayName: "A grown-up" },
    ]);
    expect(JSON.stringify(input)).not.toContain("Parent B");
    expect(input.usedAiHelpers).toBe(false);
    expect(await statusOf(jobA)).toBe("rendering");
  });

  it("credits only who made pages (SS-92): someone on the book with no page isn't an author; writers and illustrators apart", async () => {
    const kid = "child-no-pages";
    await db.insert(childProfile).values({ id: kid, familyId: ids.famA, nickname: "Kid Idle", ageBand: "9-12", avatar: "avatar-fox", pinHash: "hash:synthetic" });
    await db.insert(contributor).values({ id: "contrib-no-pages", bookId: ids.bookA, childProfileId: kid, role: "writer" });
    const start = await startPrintRender(as(printer), bucket, jobA);
    if (start.kind !== "render") throw new Error("expected a render");
    expect(JSON.stringify(start.input)).not.toContain("Kid Idle");
    const credited = await db.select({ w: page.writerContributorId, i: page.illustratorContributorId }).from(page).where(eq(page.bookId, ids.bookA));
    expect(credited.length).toBeGreaterThan(0);
    expect(start.input.writers.length + start.input.illustrators.length).toBeGreaterThan(0);
    for (const a of [...start.input.writers, ...start.input.illustrators]) expect(start.input.authors).toContainEqual(a);
    await db.delete(contributor).where(eq(contributor.id, "contrib-no-pages"));
    await db.delete(childProfile).where(eq(childProfile.id, kid));
  });

  it("prints the AI version chosen for a page, labelled, and only one made from the page's current drawing", async () => {
    await drawing("d-child");
    await drawing("d-ai");
    await db.update(page).set({ drawingAssetId: "d-child" }).where(eq(page.id, ids.childPage));
    const t = new Date();
    await db.insert(aiVersion).values({
      familyId: ids.famA,
      bookId: ids.bookA,
      pageId: ids.childPage,
      slot: "drawing",
      assetId: "d-ai",
      sourceAssetId: "d-child",
      feature: "magic_polish",
      provider: "synthetic",
      model: "synthetic-model",
      generatedAt: t,
      chosenAt: t,
      idleSince: t,
    });
    await approveAsIs();
    const start = await startPrintRender(as(printer), bucket, jobA);
    if (start.kind !== "render") throw new Error("expected a render");
    expect(start.input.pages[0]?.aiPicture).toBe(true);
    expect(start.input.usedAiHelpers).toBe(true);
  });

  describe("the Original art spread (SS-131)", () => {
    const aiBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 9, 9, 9]);
    // Page 1 prints a chosen AI version of the child's drawing; page 2 has no picture.
    async function aiOnPageOne(): Promise<void> {
      await drawing("d-child");
      const aiKey = `media/${crypto.randomUUID()}`;
      await db.insert(asset).values({ id: "d-ai", familyId: ids.famA, bookId: ids.bookA, kind: "drawing", status: "ready", r2Key: aiKey, contentType: "image/png" });
      await bucket.put(aiKey, aiBytes.slice().buffer, { httpMetadata: { contentType: "image/png" }, onlyIf: { etagDoesNotMatch: "*" } });
      await db.update(page).set({ drawingAssetId: "d-child" }).where(eq(page.id, ids.childPage));
      const t = new Date();
      await db.insert(aiVersion).values({ familyId: ids.famA, bookId: ids.bookA, pageId: ids.childPage, slot: "drawing", assetId: "d-ai", sourceAssetId: "d-child", feature: "magic_polish", provider: "synthetic", model: "synthetic-model", generatedAt: t, chosenAt: t, idleSince: t });
    }

    it("loads each AI page's kept original, with its page number, when the grown-up chose the spread", async () => {
      await aiOnPageOne();
      await db.update(book).set({ status: "approved", originalArtSpread: true }).where(eq(book.id, ids.bookA));
      const start = await startPrintRender(as(printer), bucket, jobA);
      if (start.kind !== "render") throw new Error("expected a render");
      expect(start.input.pages[0]?.picture?.bytes).toEqual(aiBytes);
      expect(start.input.originalArt).toEqual([{ page: 1, picture: { bytes: png, contentType: "image/png" } }]);
    });

    // Regression (Codex review on PR #118): print shows no picture on a words-only page, so its
    // original has no place in the spread either.
    it("leaves out a page switched to words only, which prints no picture", async () => {
      await aiOnPageOne();
      await db.update(page).set({ layout: "text_only" }).where(eq(page.id, ids.childPage));
      await db.update(book).set({ status: "approved", originalArtSpread: true }).where(eq(book.id, ids.bookA));
      try {
        const start = await startPrintRender(as(printer), bucket, jobA);
        if (start.kind !== "render") throw new Error("expected a render");
        expect(start.input.originalArt).toEqual([]);
      } finally {
        await db.update(page).set({ layout: "picture_top" }).where(eq(page.id, ids.childPage));
      }
    });

    it("loads nothing for it when the grown-up didn't choose it", async () => {
      await aiOnPageOne();
      await approveAsIs();
      const start = await startPrintRender(as(printer), bucket, jobA);
      if (start.kind !== "render") throw new Error("expected a render");
      expect(start.input.originalArt).toEqual([]);
    });
  });

  // Regression (Codex review on PR #57): the print credit claimed AI polishing after "Keep my drawing",
  // and for read-aloud. It now follows getBookAiState: credited helpers on a current page, or a shown AI version.
  it("prints the cover's title as the book's title, copyright page included, else the book's own name (SS-221)", async () => {
    const titles = async (bookTitle: string, coverTitle: string) => {
      await db.update(book).set({ title: bookTitle }).where(eq(book.id, ids.bookA));
      await db.insert(cover).values({ bookId: ids.bookA, title: coverTitle }).onConflictDoUpdate({ target: cover.bookId, set: { title: coverTitle } });
      const content = await loadPrintBookContent(as(printer), bucket, ids.bookA);
      return [content?.title, content?.cover.title];
    };
    expect(await titles("", "Synthetic cover")).toEqual(["Synthetic cover", "Synthetic cover"]);
    expect(await titles("Synthetic book", "Synthetic cover")).toEqual(["Synthetic cover", "Synthetic cover"]);
    expect(await titles("Synthetic book", "  ")).toEqual(["Synthetic book", "Synthetic book"]);
    expect(await titles("", "")).toEqual(["", ""]);
  });

  it("says AI made a picture only when the page's layout prints one (SS-237)", async () => {
    await drawing("d-ai");
    const t = new Date();
    await db.insert(aiVersion).values({ familyId: ids.famA, bookId: ids.bookA, pageId: ids.childPage, slot: "drawing", assetId: "d-ai", sourceAssetId: null, feature: "page_picture", provider: "synthetic", model: "synthetic-model", generatedAt: t, chosenAt: t, idleSince: t });
    for (const [layout, aiMadePictures] of [["picture_top", true], ["text_only", false]] as const) {
      await db.update(page).set({ layout }).where(eq(page.id, ids.childPage));
      await db.update(printJob).set({ status: "queued" }).where(eq(printJob.id, jobA));
      await approveAsIs();
      const start = await startPrintRender(as(printer), bucket, jobA);
      if (start.kind !== "render") throw new Error("expected a render");
      expect(start.input.aiMadePictures, layout).toBe(aiMadePictures);
      expect(start.input.usedAiHelpers, layout).toBe(false);
    }
  });

  it("credits AI helpers on the copyright page only as the editor and preview do", async () => {
    await drawing("d-child");
    await drawing("d-ai");
    await db.update(page).set({ drawingAssetId: "d-child" }).where(eq(page.id, ids.childPage));
    const t = new Date();
    const log = (feature: "magic_polish" | "read_aloud" | "story_coach") =>
      db.insert(aiUseLog).values({ familyId: ids.famA, bookId: ids.bookA, pageId: ids.childPage, actorType: "child", childProfileId: ids.childA, feature, provider: "synthetic", model: "synthetic-model", occurredAt: t });
    // Magic Polish tried, then "Keep my drawing": the version stays, not chosen; read-aloud used.
    await db.insert(aiVersion).values({ familyId: ids.famA, bookId: ids.bookA, pageId: ids.childPage, slot: "drawing", assetId: "d-ai", sourceAssetId: "d-child", feature: "magic_polish", provider: "synthetic", model: "synthetic-model", generatedAt: t, chosenAt: null, idleSince: t });
    await log("magic_polish");
    await log("read_aloud");
    await approveAsIs();
    const kept = await startPrintRender(as(printer), bucket, jobA);
    if (kept.kind !== "render") throw new Error("expected a render");
    expect(kept.input.usedAiHelpers).toBe(false);
    expect(kept.input.pages[0]?.aiPicture).toBe(false);

    // Story Coach on a current page does count.
    await db.update(printJob).set({ status: "queued" }).where(eq(printJob.id, jobA));
    await log("story_coach");
    // That changes the printed credit, so the book needs approving again (SS-96).
    expect((await db.select({ status: book.status }).from(book).where(eq(book.id, ids.bookA)))[0]?.status).toBe("review");
    await approveAsIs();
    const coached = await startPrintRender(as(printer), bucket, jobA);
    if (coached.kind !== "render") throw new Error("expected a render");
    expect(coached.input.usedAiHelpers).toBe(true);
  });

  it("returns already_rendered for a job that is done, so a repeat delivery does nothing", async () => {
    await db.update(printJob).set({ status: "rendered" }).where(eq(printJob.id, jobA));
    expect(await startPrintRender(as(printer), bucket, jobA)).toEqual({ kind: "already_rendered" });
  });

  it("blocked: a book that isn't approved stays queued", async () => {
    await db.update(book).set({ status: "draft" }).where(eq(book.id, ids.bookA));
    await expectBlocked(() => startPrintRender(as(printer), bucket, jobA), "not_approved");
    expect(await statusOf(jobA)).toBe("queued");
  });

  it("blocked: an open fan-art flag on a picture, and an open moderation flag on the text", async () => {
    await drawing("d-flagged");
    await db.insert(moderationFlag).values({ familyId: ids.famA, assetId: "d-flagged", source: "image_moderation", category: "fan_art" });
    // SS-107 (Codex, PR #87): an image flag holds the book only while the book shows the image.
    expect((await startPrintRender(as(printer), bucket, jobA)).kind).toBe("render");
    await db.update(printJob).set({ status: "queued" }).where(eq(printJob.id, jobA));
    await db.update(page).set({ drawingAssetId: "d-flagged" }).where(eq(page.id, ids.childPage));
    // Putting a picture on a page sends the book back to review; approve it again for the test.
    await db.update(book).set({ status: "approved" }).where(eq(book.id, ids.bookA));
    await expectBlocked(() => startPrintRender(as(printer), bucket, jobA), "flagged");
    await db.update(page).set({ drawingAssetId: null }).where(eq(page.id, ids.childPage));
    await db.update(book).set({ status: "approved" }).where(eq(book.id, ids.bookA));
    await db.delete(moderationFlag);
    await db.insert(moderationFlag).values({ familyId: ids.famA, bookId: ids.bookA, pageId: ids.childPage, source: "user_report", category: "violence" });
    await expectBlocked(() => startPrintRender(as(printer), bucket, jobA), "flagged");
    expect(await statusOf(jobA)).toBe("queued");
  });

  it("a resolved flag, or a flag on a dropped AI output, doesn't block", async () => {
    await db.insert(moderationFlag).values([
      { familyId: ids.famA, bookId: ids.bookA, source: "user_report", category: "fan_art", status: "resolved" },
      { familyId: ids.famA, pageId: ids.childPage, source: "ai_output", category: "profanity", aiFeature: "story_coach" },
    ]);
    expect((await startPrintRender(as(printer), bucket, jobA)).kind).toBe("render");
  });

  it("blocked: a staff review hold, and a legal hold on the family", async () => {
    await db.update(book).set({ reviewHold: "blocked" }).where(eq(book.id, ids.bookA));
    await expectBlocked(() => startPrintRender(as(printer), bucket, jobA), "review_hold");
    await db.update(book).set({ reviewHold: null }).where(eq(book.id, ids.bookA));
    await db.update(family).set({ legalHold: true }).where(eq(family.id, ids.famA));
    await expectBlocked(() => startPrintRender(as(printer), bucket, jobA), "legal_hold");
    expect(await statusOf(jobA)).toBe("queued");
  });

  it("blocked: a cancelled job never renders", async () => {
    await db.update(printJob).set({ status: "cancelled" }).where(eq(printJob.id, jobA));
    await expectBlocked(() => startPrintRender(as(printer), bucket, jobA), "job_closed");
  });

  it("denied: a parent (even with the PIN), a child, staff and the other jobs; a missing job looks the same as another's", async () => {
    await expectDenied(() => startPrintRender(as(parent(ids.parentA, ids.famA, true)), bucket, jobA), "system_only");
    await expectDenied(() => startPrintRender(as(actors.childA), bucket, jobA), "system_only");
    await expectDenied(() => startPrintRender(as(admin), bucket, jobA), "system_only");
    await expectDenied(() => startPrintRender(as(retention), bucket, jobA), "system_not_allowed");
    await expectDenied(() => startPrintRender(as(printer), bucket, "00000000-0000-4000-8000-00000000dead"), "not_found");
    expect(await statusOf(jobA)).toBe("queued");
  });

  it("cross-family: another family's parent can't render family A's job, and family B's job stops once B withdraws consent", async () => {
    await expectDenied(() => startPrintRender(as(parent(ids.parentC, ids.famC, true)), bucket, jobA), "system_only");
    await expectDenied(() => startPrintRender(as(actors.coAuthorB), bucket, jobA), "system_only");
    expect((await startPrintRender(as(printer), bucket, jobB)).kind).toBe("render");
    await db.update(printJob).set({ status: "queued" }).where(eq(printJob.id, jobB));
    await revoke(db, ids.famB, "vpc", ids.parentB);
    try {
      await expectDenied(() => startPrintRender(as(printer), bucket, jobB), "consent_required");
      // Family A's job is unaffected.
      expect((await startPrintRender(as(printer), bucket, jobA)).kind).toBe("render");
    } finally {
      await db.insert((await import("../../src/schema")).consentRecord).values({ familyId: ids.famB, parentUserId: ids.parentB, purpose: "vpc", action: "granted", method: "card_check", noticeVersion: "test-1" });
    }
  });
});

describe("savePrintRender", () => {
  it("allowed: stores both PDFs as ready print files of the book, and marks the job rendered", async () => {
    await startPrintRender(as(printer), bucket, jobA);
    await savePrintRender(as(printer), bucket, jobA, { interior: pdfA, cover: pdfB });
    const [job] = await db.select().from(printJob).where(eq(printJob.id, jobA));
    expect(job?.status).toBe("rendered");
    expect(job?.renderedAt).not.toBeNull();
    const files = await printFiles();
    expect(files).toHaveLength(2);
    expect(files.every((f) => f.status === "ready" && f.bookId === ids.bookA && f.contentType === "application/pdf")).toBe(true);
    const interior = files.find((f) => f.id === job?.pdfAssetId);
    const coverFile = files.find((f) => f.id === job?.coverPdfAssetId);
    expect(new Uint8Array(await new Response((await bucket.get(interior!.r2Key))!.body).arrayBuffer())).toEqual(pdfA);
    expect(new Uint8Array(await new Response((await bucket.get(coverFile!.r2Key))!.body).arrayBuffer())).toEqual(pdfB);
    // Keys are a prefix and a random UUID only.
    for (const f of files) expect(f.r2Key).toMatch(/^media\/[0-9a-f-]{36}$/);

    // A repeat delivery stores nothing more.
    await savePrintRender(as(printer), bucket, jobA, { interior: pdfA, cover: pdfB });
    expect(await printFiles()).toHaveLength(2);
  });

  it("blocked: a flag raised while Chromium ran stops the store, and the new files are deleted again", async () => {
    await startPrintRender(as(printer), bucket, jobA);
    await db.insert(moderationFlag).values({ familyId: ids.famA, bookId: ids.bookA, source: "user_report", category: "fan_art" });
    await expectBlocked(() => savePrintRender(as(printer), bucket, jobA, { interior: pdfA, cover: pdfB }), "flagged");
    expect(await printFiles()).toEqual([]);
    expect(await db.select().from(mediaDeletion)).toEqual([]);
    expect(await statusOf(jobA)).toBe("rendering");
  });

  it("blocked: un-approving the book while rendering stops the store", async () => {
    await startPrintRender(as(printer), bucket, jobA);
    await db.update(book).set({ status: "draft" }).where(eq(book.id, ids.bookA));
    await expectBlocked(() => savePrintRender(as(printer), bucket, jobA, { interior: pdfA, cover: pdfB }), "not_approved");
    expect(await printFiles()).toEqual([]);
  });

  it("a new render after a preflight failure replaces the earlier files, deleting them", async () => {
    await startPrintRender(as(printer), bucket, jobA);
    const oldKey = await printPdf("old-pdf");
    await db.update(printJob).set({ pdfAssetId: "old-pdf" }).where(eq(printJob.id, jobA));
    await savePrintRender(as(printer), bucket, jobA, { interior: pdfA, cover: pdfB });
    expect(await db.select().from(asset).where(eq(asset.id, "old-pdf"))).toEqual([]);
    expect(await bucket.get(oldKey)).toBeNull();
    expect(await printFiles()).toHaveLength(2);
  });

  it("refuses to store for a job that isn't rendering", async () => {
    await expectBlocked(() => savePrintRender(as(printer), bucket, jobA, { interior: pdfA, cover: pdfB }), "job_closed");
    expect(await printFiles()).toEqual([]);
  });

  it("denied: anyone but the print job, and another family's parent", async () => {
    await startPrintRender(as(printer), bucket, jobA);
    await expectDenied(() => savePrintRender(as(parent(ids.parentA, ids.famA, true)), bucket, jobA, { interior: pdfA, cover: pdfB }), "system_only");
    await expectDenied(() => savePrintRender(as(parent(ids.parentC, ids.famC, true)), bucket, jobA, { interior: pdfA, cover: pdfB }), "system_only");
    await expectDenied(() => savePrintRender(as(retention), bucket, jobA, { interior: pdfA, cover: pdfB }), "system_not_allowed");
    expect(await printFiles()).toEqual([]);
  });
});

describe("the picture rule while image moderation is on (SS-184)", () => {
  const mustPass: PrintPictureRule = () => Promise.resolve({ picturesMustPass: true });
  const off: PrintPictureRule = () => Promise.resolve({});

  afterEach(async () => {
    await db.delete(cover).where(eq(cover.bookId, ids.bookA));
  });

  /** Put a stored drawing on the child's page, then approve the book again (a new picture sends it back to review). */
  async function drawingOnPage(id: string, moderationStatus: "unchecked" | "held" | "passed" | "blocked"): Promise<void> {
    await drawing(id);
    await db.update(asset).set({ moderationStatus }).where(eq(asset.id, id));
    await db.update(page).set({ drawingAssetId: id }).where(eq(page.id, ids.childPage));
    await approveAsIs();
  }

  it("blocked: an unchecked drawing holds the job while moderation is on for the family; the job stays queued", async () => {
    await drawingOnPage("d-unchecked", "unchecked");
    await expectBlocked(() => startPrintRender(as(printer), bucket, jobA, { pictureRule: mustPass }), "picture_unchecked");
    expect(await statusOf(jobA)).toBe("queued");
  });

  it("allowed: the same drawing prints while moderation is off, and once it passed while moderation is on", async () => {
    await drawingOnPage("d-unchecked", "unchecked");
    expect((await startPrintRender(as(printer), bucket, jobA, { pictureRule: off })).kind).toBe("render");
    await db.update(printJob).set({ status: "queued" }).where(eq(printJob.id, jobA));
    expect((await startPrintRender(as(printer), bucket, jobA)).kind).toBe("render");
    await db.update(printJob).set({ status: "queued" }).where(eq(printJob.id, jobA));
    await db.update(asset).set({ moderationStatus: "passed" }).where(eq(asset.id, "d-unchecked"));
    expect((await startPrintRender(as(printer), bucket, jobA, { pictureRule: mustPass })).kind).toBe("render");
  });

  it("blocked: an unchecked front-cover picture holds the job too", async () => {
    await drawing("d-cover");
    await db.insert(cover).values({ bookId: ids.bookA, title: "Synthetic cover", frontImageAssetId: "d-cover" });
    await approveAsIs();
    await expectBlocked(() => startPrintRender(as(printer), bucket, jobA, { pictureRule: mustPass }), "picture_unchecked");
    await db.update(asset).set({ moderationStatus: "passed" }).where(eq(asset.id, "d-cover"));
    expect((await startPrintRender(as(printer), bucket, jobA, { pictureRule: mustPass })).kind).toBe("render");
  });

  it("a held or blocked picture still says picture_hidden, whether moderation is on or off", async () => {
    await drawingOnPage("d-held", "held");
    await expectBlocked(() => startPrintRender(as(printer), bucket, jobA), "picture_hidden");
    await expectBlocked(() => startPrintRender(as(printer), bucket, jobA, { pictureRule: mustPass }), "picture_hidden");
    expect(await statusOf(jobA)).toBe("queued");
  });

  it("asks the rule for the job's own family, at the start and again before the store", async () => {
    const asked: string[] = [];
    const rule: PrintPictureRule = (scope) => {
      asked.push(scope.familyId);
      return Promise.resolve({});
    };
    await startPrintRender(as(printer), bucket, jobB, { pictureRule: rule });
    await savePrintRender(as(printer), bucket, jobB, { interior: pdfA, cover: pdfB }, { pictureRule: rule });
    expect(asked).toEqual([ids.famB, ids.famB]);
  });

  it("blocked: moderation switched on while Chromium ran stops the store, and the new files are deleted again", async () => {
    await drawingOnPage("d-unchecked", "unchecked");
    expect((await startPrintRender(as(printer), bucket, jobA, { pictureRule: off })).kind).toBe("render");
    await expectBlocked(() => savePrintRender(as(printer), bucket, jobA, { interior: pdfA, cover: pdfB }, { pictureRule: mustPass }), "picture_unchecked");
    expect(await printFiles()).toEqual([]);
    expect(await statusOf(jobA)).toBe("rendering");
  });

  it("a rule that can't answer (the flag service is down) claims nothing, so the message retries", async () => {
    const failing: PrintPictureRule = () => Promise.reject(new Error("flags unavailable"));
    await expect(startPrintRender(as(printer), bucket, jobA, { pictureRule: failing })).rejects.toThrow("flags unavailable");
    expect(await statusOf(jobA)).toBe("queued");
  });

  it("denied: the rule never runs for someone who may not render the job", async () => {
    let asked = false;
    const rule: PrintPictureRule = () => {
      asked = true;
      return Promise.resolve({ picturesMustPass: true });
    };
    await expectDenied(() => startPrintRender(as(parent(ids.parentA, ids.famA, true)), bucket, jobA, { pictureRule: rule }), "system_only");
    await expectDenied(() => startPrintRender(as(parent(ids.parentB, ids.famB, true)), bucket, jobA, { pictureRule: rule }), "system_only");
    expect(asked).toBe(false);
  });
});

describe("recordPrintPreflightFailure", () => {
  it("allowed: marks a rendering job preflight_failed; a later run may render it again", async () => {
    await startPrintRender(as(printer), bucket, jobA);
    await recordPrintPreflightFailure(as(printer), jobA);
    expect(await statusOf(jobA)).toBe("preflight_failed");
    expect((await startPrintRender(as(printer), bucket, jobA)).kind).toBe("render");
  });

  it("denied: a parent, another family's parent and the retention job", async () => {
    await startPrintRender(as(printer), bucket, jobA);
    await expectDenied(() => recordPrintPreflightFailure(as(parent(ids.parentA, ids.famA, true)), jobA), "system_only");
    await expectDenied(() => recordPrintPreflightFailure(as(parent(ids.parentC, ids.famC, true)), jobA), "system_only");
    await expectDenied(() => recordPrintPreflightFailure(as(retention), jobA), "system_not_allowed");
    expect(await statusOf(jobA)).toBe("rendering");
  });
});

describe("purgeExpiredPrintFiles (retention row print_files)", () => {
  const now = Date.parse("2027-06-01T00:00:00.000Z");
  const daysAgo = (d: number) => new Date(now - daysToMs(d));

  it("allowed: deletes files 60 days after delivery, 90 after shipping, 30 after a cancellation, and unclaimed files after a day", async () => {
    const keys = {
      delivered: await printPdf("delivered", { createdAt: daysAgo(200) }),
      deliveredRecent: await printPdf("delivered-recent", { createdAt: daysAgo(200) }),
      shipped: await printPdf("shipped", { createdAt: daysAgo(200) }),
      shippedRecent: await printPdf("shipped-recent", { createdAt: daysAgo(200) }),
      cancelled: await printPdf("cancelled", { createdAt: daysAgo(200), familyId: ids.famB, bookId: bookB }),
      orphan: await printPdf("orphan", { createdAt: daysAgo(2) }),
      orphanNew: await printPdf("orphan-new", { createdAt: new Date(now - 60_000) }),
    };
    const job = (id: string, values: Partial<typeof printJob.$inferInsert>) =>
      db.insert(printJob).values({ id: crypto.randomUUID(), orderItemId: "item-a", vendor: "interim", pdfAssetId: id, ...values });
    await db.delete(printJob);
    await job("delivered", { status: "delivered", shippedAt: daysAgo(70), deliveredAt: daysAgo(retentionPeriods.printFileAfterDeliveryDays + 1) });
    await job("delivered-recent", { status: "delivered", shippedAt: daysAgo(200), deliveredAt: daysAgo(retentionPeriods.printFileAfterDeliveryDays - 1) });
    await job("shipped", { status: "shipped", shippedAt: daysAgo(retentionPeriods.printFileAfterShipDays + 1) });
    await job("shipped-recent", { status: "shipped", shippedAt: daysAgo(retentionPeriods.printFileAfterShipDays - 1) });
    await db.insert(printJob).values({ id: crypto.randomUUID(), orderItemId: "item-b", vendor: "interim", coverPdfAssetId: "cancelled", status: "cancelled", updatedAt: daysAgo(retentionPeriods.printFileAfterCancelDays + 1) });

    const result = await purgeExpiredPrintFiles(as(retention), bucket, now);
    expect(result).toEqual({ deleted: 4, held: 0, filesPending: 0 });
    const left = (await printFiles()).map((f) => f.id).sort();
    expect(left).toEqual(["delivered-recent", "orphan-new", "shipped-recent"]);
    for (const k of [keys.delivered, keys.shipped, keys.cancelled, keys.orphan]) expect(await bucket.get(k)).toBeNull();
    for (const k of [keys.deliveredRecent, keys.shippedRecent, keys.orphanNew]) expect(await bucket.get(k)).not.toBeNull();
    // The jobs stay (order records), pointing at nothing.
    expect((await db.select().from(printJob)).filter((j) => j.pdfAssetId !== null || j.coverPdfAssetId !== null)).toHaveLength(2);
  });

  it("a family on legal hold keeps its files, counted as held", async () => {
    const key = await printPdf("held", { createdAt: daysAgo(10) });
    await db.update(family).set({ legalHold: true }).where(eq(family.id, ids.famA));
    expect(await purgeExpiredPrintFiles(as(retention), bucket, now)).toEqual({ deleted: 0, held: 1, filesPending: 0 });
    expect(await bucket.get(key)).not.toBeNull();
  });

  it("leaves other kinds of file alone", async () => {
    await drawing("a-drawing");
    await db.update(asset).set({ createdAt: daysAgo(400) });
    expect((await purgeExpiredPrintFiles(as(retention), bucket, now)).deleted).toBe(0);
    expect(await db.select().from(asset).where(eq(asset.id, "a-drawing"))).toHaveLength(1);
  });

  it("denied: the print job, the backup job and a parent can't run it, and nothing is deleted", async () => {
    await printPdf("orphan", { createdAt: daysAgo(10) });
    await expectDenied(() => purgeExpiredPrintFiles(as(printer), bucket, now), "system_not_allowed");
    await expectDenied(() => purgeExpiredPrintFiles(as({ kind: "system", job: "backup" }), bucket, now), "system_not_allowed");
    await expectDenied(() => purgeExpiredPrintFiles(as(parent(ids.parentA, ids.famA, true)), bucket, now), "system_only");
    expect(await printFiles()).toHaveLength(1);
  });

  it("cross-family: only due files are deleted, family by family; another family's recent file stays", async () => {
    await printPdf("a-orphan", { createdAt: daysAgo(10) });
    await printPdf("b-recent", { createdAt: new Date(now - 60_000), familyId: ids.famB, bookId: bookB });
    expect((await purgeExpiredPrintFiles(as(retention), bucket, now)).deleted).toBe(1);
    expect((await printFiles()).map((f) => f.id)).toEqual(["b-recent"]);
  });
});

describe("print files go with the child (deleteChildProfile)", () => {
  // Regression (Codex review on PR #57): a child deleted while their co-authored book was rendering got
  // their pages and nickname back in the stored PDFs. The deletion now sends the job back to `queued`,
  // so the store refuses and deletes its new files.
  it("a child deleted mid-render: the store is refused, nothing of theirs is stored, and the job waits for a new render", async () => {
    const kid = "child-mid-render";
    const contrib = "contrib-mid-render";
    await db.insert(childProfile).values({ id: kid, familyId: ids.famA, nickname: "Kid M", ageBand: "5-8", avatar: "avatar-fox", pinHash: "hash:synthetic" });
    await db.insert(contributor).values({ id: contrib, bookId: ids.bookA, childProfileId: kid, role: "illustrator" });
    // Authors come from page credits (SS-92): the child drew a page.
    await db.update(page).set({ illustratorContributorId: contrib }).where(eq(page.id, ids.coAuthorPage));
    await approveAsIs();
    const start = await startPrintRender(as(printer), bucket, jobA);
    if (start.kind !== "render") throw new Error("expected a render");
    expect(JSON.stringify(start.input.authors)).toContain("Kid M");

    await deleteChildProfile(as(parent(ids.parentA, ids.famA, true)), { bucket }, kid);
    expect(await statusOf(jobA)).toBe("queued");
    await expectBlocked(() => savePrintRender(as(printer), bucket, jobA, { interior: pdfA, cover: pdfB }), "job_closed");
    expect(await printFiles()).toEqual([]);
    expect(await db.select().from(mediaDeletion)).toEqual([]);
    // The author list changed, so the book needs approving again (SS-96); then the next render no longer has the child.
    expect((await db.select({ status: book.status }).from(book).where(eq(book.id, ids.bookA)))[0]?.status).toBe("review");
    await approveAsIs();
    const again = await startPrintRender(as(printer), bucket, jobA);
    if (again.kind !== "render") throw new Error("expected a render");
    expect(JSON.stringify(again.input.authors)).not.toContain("Kid M");
  });

  // Regression (Codex review on PR #57): a deletion that removed the pending print-file rows (and purged
  // their keys) before the uploads finished left the uploaded PDFs in R2 with no row and no queued key.
  it("a child deleted while the PDFs upload: the uploaded objects are still deleted", async () => {
    const kid = "child-mid-upload";
    await db.insert(childProfile).values({ id: kid, familyId: ids.famA, nickname: "Kid U", ageBand: "5-8", avatar: "avatar-fox", pinHash: "hash:synthetic" });
    await db.insert(contributor).values({ id: "contrib-mid-upload", bookId: ids.bookA, childProfileId: kid, role: "writer" });
    await approveAsIs();
    await startPrintRender(as(printer), bucket, jobA);
    const written: string[] = [];
    let deleted = false;
    const racing: MediaBucket = {
      get: (k) => bucket.get(k),
      delete: (k) => bucket.delete(k),
      put: async (key, value, options) => {
        if (!deleted) {
          deleted = true;
          // The pending rows exist now; the parent deletes the child before any object is uploaded.
          await deleteChildProfile(as(parent(ids.parentA, ids.famA, true)), { bucket }, kid);
        }
        written.push(key);
        return bucket.put(key, value, options);
      },
    };
    await expectBlocked(() => savePrintRender(as(printer), racing, jobA, { interior: pdfA, cover: pdfB }), "job_closed");
    expect(written).toHaveLength(2);
    for (const key of written) expect(await bucket.get(key)).toBeNull();
    expect(await printFiles()).toEqual([]);
    expect(await db.select().from(mediaDeletion)).toEqual([]);
  });

  it("a child deleted after the render: the rendered job goes back to queued and its files are deleted; another family's job is untouched", async () => {
    const kid = "child-after-render";
    await db.insert(childProfile).values({ id: kid, familyId: ids.famA, nickname: "Kid R", ageBand: "9-12", avatar: "avatar-owl", pinHash: "hash:synthetic" });
    await db.insert(contributor).values({ id: "contrib-after-render", bookId: ids.bookA, childProfileId: kid, role: "writer" });
    await approveAsIs();
    for (const job of [jobA, jobB]) {
      await startPrintRender(as(printer), bucket, job);
      await savePrintRender(as(printer), bucket, job, { interior: pdfA, cover: pdfB });
    }
    const keysA = (await db.select().from(asset).where(eq(asset.bookId, ids.bookA))).filter((a) => a.kind === "print_pdf").map((a) => a.r2Key);
    expect(keysA).toHaveLength(2);
    await deleteChildProfile(as(parent(ids.parentA, ids.famA, true)), { bucket }, kid);
    const [job] = await db.select().from(printJob).where(eq(printJob.id, jobA));
    expect(job).toMatchObject({ status: "queued", pdfAssetId: null, coverPdfAssetId: null, renderedAt: null });
    for (const key of keysA) expect(await bucket.get(key)).toBeNull();
    expect(await statusOf(jobB)).toBe("rendered");
    expect((await printFiles()).filter((f) => f.bookId === bookB)).toHaveLength(2);
  });

  it("deleting a child deletes the print files of every book they worked on, R2 objects included; other books' files stay", async () => {
    const kid = "child-print-del";
    const contrib = "contrib-print-del";
    await db.insert(childProfile).values({ id: kid, familyId: ids.famA, nickname: "Kid P", ageBand: "5-8", avatar: "avatar-fox", pinHash: "hash:synthetic" });
    await db.insert(contributor).values({ id: contrib, bookId: ids.bookA, childProfileId: kid, role: "illustrator" });
    const mine = await printPdf("pdf-book-a");
    const other = await printPdf("pdf-book-a2", { bookId: ids.bookA2 });
    await deleteChildProfile(as(parent(ids.parentA, ids.famA, true)), { bucket }, kid);
    expect(await bucket.get(mine)).toBeNull();
    expect(await bucket.get(other)).not.toBeNull();
    expect((await printFiles()).map((f) => f.id)).toEqual(["pdf-book-a2"]);
    expect(await db.select().from(childProfile).where(inArray(childProfile.id, [kid]))).toEqual([]);
  });
});
