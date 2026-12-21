import type { Actor, SystemActor } from "@storybook-studio/policy";
import { and, eq, inArray } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  approveBook,
  abandonBookPdf,
  AccessDeniedError,
  BookPdfBlockedError,
  BookPdfRateLimitedError,
  BookPdfUnavailableError,
  bookPdfRequestsPerDay,
  getBookPdf,
  purgeBookPdfs,
  readBookPdf,
  recordBookPdfFailure,
  requestBookPdf,
  saveBookPdf,
  startBookPdfRender,
  type AccessContext,
  type Database,
  type MediaBucket,
  type MediaContext,
} from "../../src/access";
import { aiVersion, asset, auditLog, book, bookPdf, contributor, family, mediaDeletion, moderationFlag, page } from "../../src/schema";
import { localD1 } from "./d1";
import { actors, ids } from "./seed";
import { seed } from "./seed";

// The parent's PDF of an approved book (SS-104), against a local D1 and R2:
// only the family's parent with the grown-up PIN asks for it, sees it and
// downloads it (never a child, a co-author or another family); the print job
// renders it; the gate (approved, no holding flag, no review hold, same
// content revision) is re-checked at every step; the hourly rule and
// deletions take it. Synthetic bytes only.

let db: Database;
let bucket: MediaBucket;
let dispose: () => Promise<void>;

const secret = btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32))));
let now = Date.now();
const media = (): MediaContext => ({
  bucket,
  signingSecret: secret,
  now: () => now,
});

const as = (actor: Actor): AccessContext => ({ db, actor });
const withPin = (actor: Actor): Actor => (actor.kind === "parent" ? { ...actor, grownUpPinVerified: true } : actor);
const parentA = withPin(actors.parentA);
const printer: SystemActor = { kind: "system", job: "print" };
const retentionJob: SystemActor = { kind: "system", job: "retention" };
const pdf = new TextEncoder().encode("%PDF-1.7 synthetic screen copy");
const bookB = "book-b-pdf";

const auditCount = async () => (await db.select({ id: auditLog.id }).from(auditLog)).length;
const rows = () => db.select().from(bookPdf);
/** The local R2 bucket can list objects (the app's MediaBucket type doesn't need to). */
const listable = () => bucket as unknown as { list(options: { prefix: string }): Promise<{ objects: unknown[] }> };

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

async function expectError(run: () => Promise<unknown>, type: new (...args: never[]) => Error): Promise<Error> {
  const error = await run().then(
    () => null,
    (e: unknown) => e,
  );
  expect(error).toBeInstanceOf(type);
  return error as Error;
}

/** Ask for and render book A's PDF; returns its row ID. */
async function readyPdf(): Promise<string> {
  const request = await requestBookPdf(as(parentA), bucket, ids.bookA, now);
  if (request.kind !== "queued") throw new Error("expected a queued PDF");
  const start = await startBookPdfRender(as(printer), bucket, request.bookPdfId);
  expect(start.kind).toBe("render");
  await saveBookPdf(as(printer), bucket, request.bookPdfId, pdf);
  return request.bookPdfId;
}

/** The token in a ready state's URL. */
async function tokenFor(bookId = ids.bookA): Promise<string> {
  const state = await getBookPdf(as(parentA), media(), bookId);
  if (state.kind !== "ready") throw new Error(`expected ready, got ${state.kind}`);
  const token = state.url.split("/").pop();
  if (!token) throw new Error("no token");
  return token;
}

const changeBook = () =>
  db
    .update(page)
    .set({ text: `Synthetic child text ${crypto.randomUUID()}` })
    .where(eq(page.id, ids.childPage));

beforeAll(async () => {
  ({ db, bucket, dispose } = await localD1());
  await seed(db);
  await db.insert(book).values({
    id: bookB,
    familyId: ids.famB,
    title: "Synthetic Book B",
    mode: "kid",
    status: "approved",
  });
  await db.insert(contributor).values({
    id: "contrib-child-b-pdf",
    bookId: bookB,
    childProfileId: ids.childB,
    role: "writer",
  });
  await db.insert(page).values({
    id: "page-b-pdf",
    bookId: bookB,
    position: 0,
    text: "Synthetic B text",
    writerContributorId: "contrib-child-b-pdf",
  });
}, 60_000);

afterAll(async () => {
  await dispose();
});

beforeEach(async () => {
  now = Date.now();
  await db.delete(bookPdf);
  await db.delete(mediaDeletion);
  await db.delete(moderationFlag);
  await db.delete(auditLog);
  await db.update(family).set({ legalHold: false });
  await db.update(page).set({ text: "Synthetic child text" }).where(eq(page.id, ids.childPage));
  await db.update(book).set({ status: "approved", reviewHold: null, originalArtSpread: false });
});

describe("requestBookPdf", () => {
  it("allowed: the family's parent with the grown-up PIN queues one PDF for the book's current version, audited with IDs only", async () => {
    const request = await requestBookPdf(as(parentA), bucket, ids.bookA, now);
    expect(request.kind).toBe("queued");
    const [row] = await rows();
    expect(row).toMatchObject({
      bookId: ids.bookA,
      familyId: ids.famA,
      status: "queued",
      r2Key: null,
    });
    const [audit] = await db.select().from(auditLog).where(eq(auditLog.action, "book.pdf_requested"));
    expect(audit).toMatchObject({
      familyId: ids.famA,
      actorId: ids.parentA,
      resourceId: ids.bookA,
    });
    expect(JSON.stringify(audit?.metadata)).not.toContain("Synthetic");
    // Asking again while it is being made sends nothing new.
    expect(await requestBookPdf(as(parentA), bucket, ids.bookA, now)).toEqual({
      kind: "preparing",
    });
    expect(await rows()).toHaveLength(1);
  });

  it("SS-107: a held or blocked picture holds the PDF; an unchecked one too, while moderation is on", async () => {
    const id = crypto.randomUUID();
    await db.insert(asset).values({ id, familyId: ids.famA, bookId: ids.bookA, kind: "drawing", status: "ready", r2Key: `media/${crypto.randomUUID()}`, contentType: "image/png" });
    await db.update(page).set({ drawingAssetId: id }).where(eq(page.id, ids.childPage));
    // A new picture sends the book back to review (migration 0024); approve it again for the test.
    await db.update(book).set({ status: "approved" }).where(eq(book.id, ids.bookA));
    try {
      await expectError(() => requestBookPdf(as(parentA), bucket, ids.bookA, now, { picturesMustPass: true }), BookPdfUnavailableError);
      await db.update(asset).set({ moderationStatus: "blocked" }).where(eq(asset.id, id));
      await expectError(() => requestBookPdf(as(parentA), bucket, ids.bookA, now), BookPdfUnavailableError);
      await db.update(asset).set({ moderationStatus: "passed" }).where(eq(asset.id, id));
      // Blocking and then passing the page's picture changed what it prints, so the book went back to review (Codex, PR #87).
      expect((await db.select({ status: book.status }).from(book).where(eq(book.id, ids.bookA)))[0]?.status).toBe("review");
      await db.update(book).set({ status: "approved" }).where(eq(book.id, ids.bookA));
      expect((await requestBookPdf(as(parentA), bucket, ids.bookA, now, { picturesMustPass: true })).kind).toBe("queued");
    } finally {
      await db.update(page).set({ drawingAssetId: null }).where(eq(page.id, ids.childPage));
      await db.delete(asset).where(eq(asset.id, id));
    }
  });

    it("SS-107 (Codex, PR #87): a PDF made while moderation was off isn't handed out or served once pictures must pass", async () => {
    const id = crypto.randomUUID();
    const r2Key = `media/${crypto.randomUUID()}`;
    // A synthetic PNG header only: print reads the bytes.
    await bucket.put(r2Key, new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).buffer, { httpMetadata: { contentType: "image/png" }, onlyIf: { etagDoesNotMatch: "*" } });
    await db.insert(asset).values({ id, familyId: ids.famA, bookId: ids.bookA, kind: "drawing", status: "ready", r2Key, contentType: "image/png" });
    await db.update(page).set({ drawingAssetId: id }).where(eq(page.id, ids.childPage));
    await db.update(book).set({ status: "approved" }).where(eq(book.id, ids.bookA));
    try {
      await readyPdf();
      const token = await tokenFor();
      expect(await getBookPdf(as(parentA), media(), ids.bookA, { picturesMustPass: true })).toEqual({ kind: "unavailable" });
      expect(await readBookPdf(as(parentA), media(), ids.bookA, token, { picturesMustPass: true })).toMatchObject({ ok: false });
      // Once the drawing passed, it is served again.
      await db.update(asset).set({ moderationStatus: "passed" }).where(eq(asset.id, id));
      expect((await getBookPdf(as(parentA), media(), ids.bookA, { picturesMustPass: true })).kind).toBe("ready");
      expect(await readBookPdf(as(parentA), media(), ids.bookA, token, { picturesMustPass: true })).toMatchObject({ ok: true });
    } finally {
      await db.update(page).set({ drawingAssetId: null }).where(eq(page.id, ids.childPage));
      await db.delete(asset).where(eq(asset.id, id));
    }
  });

    it("SS-107 (Codex, PR #87 round 3): a PDF made before a chosen AI picture was blocked is never served again, even after re-approval", async () => {
    const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const original = crypto.randomUUID();
    const version = crypto.randomUUID();
    for (const id of [original, version]) {
      const r2Key = `media/${crypto.randomUUID()}`;
      await bucket.put(r2Key, png.buffer.slice(0), { httpMetadata: { contentType: "image/png" }, onlyIf: { etagDoesNotMatch: "*" } });
      await db.insert(asset).values({ id, familyId: ids.famA, bookId: ids.bookA, kind: "drawing", status: "ready", r2Key, contentType: "image/png", moderationStatus: id === original ? "passed" : "unchecked" });
    }
    await db.update(page).set({ drawingAssetId: original }).where(eq(page.id, ids.childPage));
    const at = new Date(now);
    await db.insert(aiVersion).values({
      id: crypto.randomUUID(), familyId: ids.famA, bookId: ids.bookA, pageId: ids.childPage, slot: "drawing", assetId: version, sourceAssetId: original,
      feature: "magic_polish", provider: "synthetic", model: "synthetic-image-model", generatedAt: at, chosenAt: at, idleSince: at, createdAt: at,
    });
    await db.update(book).set({ status: "approved" }).where(eq(book.id, ids.bookA));
    try {
      await readyPdf();
      expect((await getBookPdf(as(parentA), media(), ids.bookA)).kind).toBe("ready");
      const token = await tokenFor();

      // The AI picture is blocked (moderation or a reviewer), the hold is lifted and the book approved again.
      await db.update(asset).set({ moderationStatus: "blocked" }).where(eq(asset.id, version));
      await db.update(book).set({ status: "approved" }).where(eq(book.id, ids.bookA));

      expect((await getBookPdf(as(parentA), media(), ids.bookA)).kind).toBe("none");
      expect(await readBookPdf(as(parentA), media(), ids.bookA, token)).toMatchObject({ ok: false });
    } finally {
      await db.delete(aiVersion).where(eq(aiVersion.assetId, version));
      await db.update(page).set({ drawingAssetId: null }).where(eq(page.id, ids.childPage));
      await db.delete(asset).where(inArray(asset.id, [original, version]));
    }
  });

    it("works for a printed book too, and returns ready once rendered", async () => {
    await db.update(book).set({ status: "printed" }).where(eq(book.id, ids.bookA));
    await readyPdf();
    expect(await requestBookPdf(as(parentA), bucket, ids.bookA, now)).toEqual({
      kind: "ready",
    });
  });

  it("denied: without the grown-up PIN, a child, an invited co-author, another family", async () => {
    await expectDenied(() => requestBookPdf(as(actors.parentA), bucket, ids.bookA, now), "grown_up_pin_required");
    await expectDenied(() => requestBookPdf(as(actors.childA), bucket, ids.bookA, now), "child_not_allowed");
    await expectDenied(() => requestBookPdf(as(withPin(actors.coAuthorB)), bucket, ids.bookA, now), "co_author_not_allowed");
    await expectDenied(() => requestBookPdf(as(withPin(actors.parentC)), bucket, ids.bookA, now), "outside_family");
    await expectDenied(() => requestBookPdf(as(parentA), bucket, bookB, now), "outside_family");
    await expectDenied(() => requestBookPdf(as(parentA), bucket, "no-such-book", now), "not_found");
    expect(await rows()).toHaveLength(0);
  });

  it("refuses a book that isn't approved, has a review hold or an open flag", async () => {
    for (const status of ["draft", "review"] as const) {
      await db.update(book).set({ status }).where(eq(book.id, ids.bookA));
      await expectError(() => requestBookPdf(as(parentA), bucket, ids.bookA, now), BookPdfUnavailableError);
    }
    await db.update(book).set({ status: "approved", reviewHold: "blocked" }).where(eq(book.id, ids.bookA));
    await expectError(() => requestBookPdf(as(parentA), bucket, ids.bookA, now), BookPdfUnavailableError);
    await db.update(book).set({ reviewHold: null }).where(eq(book.id, ids.bookA));
    await db.insert(moderationFlag).values({
      familyId: ids.famA,
      bookId: ids.bookA,
      pageId: ids.childPage,
      source: "user_report",
      category: "violence",
    });
    await expectError(() => requestBookPdf(as(parentA), bucket, ids.bookA, now), BookPdfUnavailableError);
    expect(await rows()).toHaveLength(0);
  });

  it(`limits a family to ${bookPdfRequestsPerDay} PDFs in 24 hours`, async () => {
    for (let i = 0; i < bookPdfRequestsPerDay; i++) {
      await db.delete(bookPdf);
      expect((await requestBookPdf(as(parentA), bucket, ids.bookA, now)).kind).toBe("queued");
    }
    await db.delete(bookPdf);
    await expectError(() => requestBookPdf(as(parentA), bucket, ids.bookA, now), BookPdfRateLimitedError);
  });

  it("a new version of the book replaces its earlier PDF, object included", async () => {
    await readyPdf();
    const [first] = await rows();
    await changeBook();
    await db.update(book).set({ status: "approved" }).where(eq(book.id, ids.bookA));
    expect((await requestBookPdf(as(parentA), bucket, ids.bookA, now)).kind).toBe("queued");
    const after = await rows();
    expect(after).toHaveLength(1);
    expect(after[0]?.id).not.toBe(first?.id);
    expect(await bucket.get(first?.r2Key ?? "")).toBeNull();
    expect(await db.select().from(mediaDeletion)).toHaveLength(0);
  });
});

describe("getBookPdf", () => {
  it("allowed: says where the PDF stands, and signs a short-lived link once ready", async () => {
    expect(await getBookPdf(as(parentA), media(), ids.bookA)).toEqual({
      kind: "none",
    });
    const request = await requestBookPdf(as(parentA), bucket, ids.bookA, now);
    expect(await getBookPdf(as(parentA), media(), ids.bookA)).toEqual({
      kind: "preparing",
    });
    if (request.kind !== "queued") throw new Error("expected queued");
    await saveBookPdf(as(printer), bucket, request.bookPdfId, pdf);
    const state = await getBookPdf(as(parentA), media(), ids.bookA);
    expect(state.kind).toBe("ready");
    if (state.kind !== "ready") return;
    expect(state.url).toMatch(new RegExp(`^/books/${ids.bookA}/pdf/v1\\.`));
    expect(state.byteSize).toBe(pdf.byteLength);
  });

  it("a queue that stalled, or a failed render, shows as failed so the parent can ask again", async () => {
    const request = await requestBookPdf(as(parentA), bucket, ids.bookA, now);
    now += 16 * 60 * 1000;
    expect(await getBookPdf(as(parentA), media(), ids.bookA)).toEqual({
      kind: "failed",
    });
    if (request.kind !== "queued") throw new Error("expected queued");
    await recordBookPdfFailure(as(printer), request.bookPdfId);
    expect(await getBookPdf(as(parentA), media(), ids.bookA)).toEqual({
      kind: "failed",
    });
    expect((await requestBookPdf(as(parentA), bucket, ids.bookA, now)).kind).toBe("queued");
  });

  // Regression (Codex review on PR #118): approving again with the other "Original art" choice (SS-131)
  // changes what the book prints even when nothing was edited (a staff decision sends a book back to
  // review without an edit), so the PDF made before isn't the book any more.
  it("not ready once the book is approved again with another Original art choice, and a new one can be made", async () => {
    await readyPdf();
    expect((await getBookPdf(as(parentA), media(), ids.bookA)).kind).toBe("ready");
    await db.update(book).set({ status: "review" }).where(eq(book.id, ids.bookA));
    await approveBook(as(parentA), bucket, ids.bookA, "hardcover_8_5x8_5", { originalArt: true });
    expect((await getBookPdf(as(parentA), media(), ids.bookA)).kind).toBe("none");
    expect((await requestBookPdf(as(parentA), bucket, ids.bookA, now)).kind).toBe("queued");
  });

  it("unavailable once the book changes (back to review)", async () => {
    await readyPdf();
    await changeBook();
    expect(await getBookPdf(as(parentA), media(), ids.bookA)).toEqual({
      kind: "unavailable",
    });
  });

  it("denied: a child, without the PIN, another family", async () => {
    await expectDenied(() => getBookPdf(as(actors.childA), media(), ids.bookA), "child_not_allowed");
    await expectDenied(() => getBookPdf(as(actors.parentA), media(), ids.bookA), "grown_up_pin_required");
    await expectDenied(() => getBookPdf(as(withPin(actors.parentC)), media(), ids.bookA), "outside_family");
  });
});

describe("readBookPdf", () => {
  it("allowed: the parent with the PIN downloads the PDF through the signed link, more than once", async () => {
    await readyPdf();
    const token = await tokenFor();
    for (let i = 0; i < 2; i++) {
      const result = await readBookPdf(as(parentA), media(), ids.bookA, token);
      expect(result.ok).toBe(true);
      if (!result.ok) return;
      expect(result.size).toBe(pdf.byteLength);
      expect(result.filename).toMatch(/^storybook-\d{4}-\d{2}-\d{2}\.pdf$/);
      expect(new Uint8Array(await new Response(result.body).arrayBuffer())).toEqual(pdf);
    }
  });

  it("denied: a child (in kid mode on the same device), without the PIN, a co-author, another family", async () => {
    await readyPdf();
    const token = await tokenFor();
    await expectDenied(() => readBookPdf(as(actors.childA), media(), ids.bookA, token), "child_not_allowed");
    await expectDenied(() => readBookPdf(as(actors.parentA), media(), ids.bookA, token), "grown_up_pin_required");
    await expectDenied(() => readBookPdf(as(withPin(actors.coAuthorB)), media(), ids.bookA, token), "co_author_not_allowed");
    await expectDenied(() => readBookPdf(as(withPin(actors.parentC)), media(), ids.bookA, token), "outside_family");
  });

  it("refuses a link for another book's path like a missing PDF", async () => {
    await readyPdf();
    const token = await tokenFor();
    await expectDenied(() => readBookPdf(as(parentA), media(), ids.bookA2, token), "not_found");
  });

  it("404s an expired or forged token, and a PDF of a book that changed or was held", async () => {
    await readyPdf();
    const token = await tokenFor();
    expect(await readBookPdf(as(parentA), media(), ids.bookA, `${token}x`)).toMatchObject({ ok: false, status: 404 });
    const later = now;
    now += 6 * 60 * 1000;
    expect(await readBookPdf(as(parentA), media(), ids.bookA, token)).toEqual({
      ok: false,
      status: 404,
      reason: "expired",
    });
    now = later;
    await db.update(book).set({ reviewHold: "blocked" }).where(eq(book.id, ids.bookA));
    expect(await readBookPdf(as(parentA), media(), ids.bookA, token)).toEqual({
      ok: false,
      status: 404,
      reason: "pdf_gone",
    });
    await db.update(book).set({ reviewHold: null }).where(eq(book.id, ids.bookA));
    await changeBook();
    await db.update(book).set({ status: "approved" }).where(eq(book.id, ids.bookA));
    // Approved again, but a newer version: the old PDF is not it.
    expect(await readBookPdf(as(parentA), media(), ids.bookA, token)).toEqual({
      ok: false,
      status: 404,
      reason: "pdf_gone",
    });
  });

  it("an asset token can't name a PDF, and a PDF token is refused by an asset download", async () => {
    await readyPdf();
    const token = await tokenFor();
    const { readSignedMedia } = await import("../../src/access");
    const served = await readSignedMedia(db, media(), token);
    expect(served).toMatchObject({ ok: false, status: 404 });
  });
});

describe("abandonBookPdf", () => {
  it("allowed: the parent marks a queued PDF whose message never went out as failed, and can ask again", async () => {
    const request = await requestBookPdf(as(parentA), bucket, ids.bookA, now);
    if (request.kind !== "queued") throw new Error("expected queued");
    await abandonBookPdf(as(parentA), ids.bookA, request.bookPdfId);
    expect(await getBookPdf(as(parentA), media(), ids.bookA)).toEqual({ kind: "failed" });
    expect((await requestBookPdf(as(parentA), bucket, ids.bookA, now)).kind).toBe("queued");
  });

  it("leaves a ready PDF, and another book's, as they are", async () => {
    const id = await readyPdf();
    await abandonBookPdf(as(parentA), ids.bookA2, id);
    await abandonBookPdf(as(parentA), ids.bookA, id);
    expect((await rows())[0]?.status).toBe("ready");
  });

  it("denied: a child, without the PIN, a co-author, another family", async () => {
    const request = await requestBookPdf(as(parentA), bucket, ids.bookA, now);
    if (request.kind !== "queued") throw new Error("expected queued");
    await expectDenied(() => abandonBookPdf(as(actors.childA), ids.bookA, request.bookPdfId), "child_not_allowed");
    await expectDenied(() => abandonBookPdf(as(actors.parentA), ids.bookA, request.bookPdfId), "grown_up_pin_required");
    await expectDenied(() => abandonBookPdf(as(withPin(actors.coAuthorB)), ids.bookA, request.bookPdfId), "co_author_not_allowed");
    await expectDenied(() => abandonBookPdf(as(withPin(actors.parentC)), ids.bookA, request.bookPdfId), "outside_family");
    expect((await rows())[0]?.status).toBe("queued");
  });
});

describe("startBookPdfRender, saveBookPdf, recordBookPdfFailure", () => {
  it("allowed: the print job loads the book and stores the PDF under export/", async () => {
    const request = await requestBookPdf(as(parentA), bucket, ids.bookA, now);
    if (request.kind !== "queued") throw new Error("expected queued");
    const start = await startBookPdfRender(as(printer), bucket, request.bookPdfId);
    if (start.kind !== "render") throw new Error("expected render");
    expect(start.content.pages.map((p) => p.text)).toEqual(["Synthetic child text", "Synthetic adult text"]);
    expect(start.content.authors).toContainEqual({
      kind: "child",
      nickname: "Kid A",
      ageBand: "5-8",
    });
    await saveBookPdf(as(printer), bucket, request.bookPdfId, pdf);
    const [row] = await rows();
    expect(row?.status).toBe("ready");
    expect(row?.r2Key).toMatch(/^export\//);
    expect(await startBookPdfRender(as(printer), bucket, request.bookPdfId)).toEqual({ kind: "already_rendered" });
    // A repeat delivery stores nothing more.
    await saveBookPdf(as(printer), bucket, request.bookPdfId, pdf);
    expect((await rows())[0]?.r2Key).toBe(row?.r2Key);
  });

  it("blocked: the book changed before the job ran, or while it rendered (the new file is deleted again)", async () => {
    const request = await requestBookPdf(as(parentA), bucket, ids.bookA, now);
    if (request.kind !== "queued") throw new Error("expected queued");
    const before = (await listable().list({ prefix: "export/" })).objects.length;
    await changeBook();
    const error = await expectError(() => startBookPdfRender(as(printer), bucket, request.bookPdfId), BookPdfBlockedError);
    expect((error as BookPdfBlockedError).reason).toBe("unavailable");
    const saved = await expectError(() => saveBookPdf(as(printer), bucket, request.bookPdfId, pdf), BookPdfBlockedError);
    expect((saved as BookPdfBlockedError).reason).toBe("unavailable");
    expect((await rows())[0]).toMatchObject({ status: "queued", r2Key: null });
    expect((await listable().list({ prefix: "export/" })).objects).toHaveLength(before);
  });

  it("denied: anyone but the print job, and a missing PDF", async () => {
    const request = await requestBookPdf(as(parentA), bucket, ids.bookA, now);
    if (request.kind !== "queued") throw new Error("expected queued");
    await expectDenied(() => startBookPdfRender(as(parentA), bucket, request.bookPdfId), "system_only");
    await expectDenied(() => saveBookPdf(as(parentA), bucket, request.bookPdfId, pdf), "system_only");
    await expectDenied(() => recordBookPdfFailure(as(actors.childA), request.bookPdfId), "system_only");
    await expectDenied(() => startBookPdfRender(as(retentionJob), bucket, request.bookPdfId), "system_not_allowed");
    await expectDenied(() => startBookPdfRender(as(printer), bucket, crypto.randomUUID()), "not_found");
  });

  it("denied: the print job for a family that withdrew consent", async () => {
    await db.insert(book).values({
      id: "book-n-pdf",
      familyId: ids.famNoConsent,
      title: "Synthetic Book N",
      mode: "parent",
      status: "approved",
    });
    const id = crypto.randomUUID();
    await db.insert(bookPdf).values({
      id,
      familyId: ids.famNoConsent,
      bookId: "book-n-pdf",
      contentRevision: 0,
      createdAt: new Date(now),
      expiresAt: new Date(now + 3600_000),
    });
    await expectDenied(() => startBookPdfRender(as(printer), bucket, id), "consent_required");
    await db.delete(book).where(eq(book.id, "book-n-pdf"));
  });
});

describe("purgeBookPdfs", () => {
  it("allowed: the retention job deletes expired, failed and out-of-date PDFs with their objects, and keeps current ones", async () => {
    await readyPdf();
    const [current] = await rows();
    // An expired one of book A2, a failed one, and one for an old version.
    const make = async (values: Partial<typeof bookPdf.$inferInsert>) => {
      const key = `export/${crypto.randomUUID()}`;
      await bucket.put(key, pdf.buffer as ArrayBuffer, { httpMetadata: { contentType: "application/pdf" }, onlyIf: { etagDoesNotMatch: "*" } });
      const id = crypto.randomUUID();
      await db.insert(bookPdf).values({
        id,
        familyId: ids.famA,
        bookId: ids.bookA2,
        contentRevision: 0,
        status: "ready",
        r2Key: key,
        byteSize: pdf.byteLength,
        createdAt: new Date(now),
        expiresAt: new Date(now + 3600_000),
        ...values,
      });
      return key;
    };
    await db.update(book).set({ status: "approved" }).where(eq(book.id, ids.bookA2));
    const expired = await make({ expiresAt: new Date(now - 1) });
    const failed = await make({
      status: "failed",
      r2Key: null,
      byteSize: null,
    });
    void failed;
    const stale = await make({ contentRevision: 99 });
    const result = await purgeBookPdfs(as(retentionJob), bucket, new Date(now));
    expect(result).toEqual({ deleted: 3, held: 0 });
    expect((await rows()).map((r) => r.id)).toEqual([current?.id]);
    for (const key of [expired, stale]) expect(await bucket.get(key)).toBeNull();
    expect(await bucket.get(current?.r2Key ?? "")).not.toBeNull();
    expect(await db.select().from(mediaDeletion)).toHaveLength(0);
  });

  it("deletes more than one chunk of rendered PDFs in one run (D1's 100-parameter limit)", async () => {
    await db.update(book).set({ status: "approved" }).where(eq(book.id, ids.bookA2));
    const keys: string[] = [];
    for (let i = 0; i < 120; i++) {
      const key = `export/${crypto.randomUUID()}`;
      keys.push(key);
      await bucket.put(key, pdf.buffer as ArrayBuffer, { httpMetadata: { contentType: "application/pdf" }, onlyIf: { etagDoesNotMatch: "*" } });
      await db.insert(bookPdf).values({
        id: crypto.randomUUID(),
        familyId: ids.famA,
        bookId: ids.bookA2,
        contentRevision: 0,
        status: "ready",
        r2Key: key,
        byteSize: pdf.byteLength,
        createdAt: new Date(now - 2),
        expiresAt: new Date(now - 1),
      });
    }
    expect(await purgeBookPdfs(as(retentionJob), bucket, new Date(now))).toEqual({ deleted: 120, held: 0 });
    expect(await rows()).toHaveLength(0);
    expect(await db.select().from(mediaDeletion)).toHaveLength(0);
    for (const key of keys.slice(0, 3)) expect(await bucket.get(key)).toBeNull();
  });

  it("keeps a family's PDFs while it is on legal hold", async () => {
    await readyPdf();
    await db.update(family).set({ legalHold: true }).where(eq(family.id, ids.famA));
    expect(await purgeBookPdfs(as(retentionJob), bucket, new Date(now + 25 * 3600_000))).toEqual({ deleted: 0, held: 1 });
    expect(await rows()).toHaveLength(1);
  });

  it("denied: anyone but the retention job", async () => {
    await expectDenied(() => purgeBookPdfs(as(parentA), bucket), "system_only");
    await expectDenied(() => purgeBookPdfs(as(printer), bucket), "system_not_allowed");
  });
});

describe("deleting the book", () => {
  it("deletes its PDF rows and queues their objects for deletion", async () => {
    await db.insert(book).values({
      id: "book-gone",
      familyId: ids.famA,
      title: "Synthetic Book Gone",
      mode: "parent",
      status: "approved",
    });
    const id = crypto.randomUUID();
    const key = `export/${crypto.randomUUID()}`;
    await db.insert(bookPdf).values({
      id,
      familyId: ids.famA,
      bookId: "book-gone",
      contentRevision: 0,
      status: "ready",
      r2Key: key,
      byteSize: 1,
      createdAt: new Date(now),
      expiresAt: new Date(now + 3600_000),
    });
    await db.delete(book).where(eq(book.id, "book-gone"));
    expect(await db.select().from(bookPdf).where(eq(bookPdf.id, id))).toHaveLength(0);
    const queued = await db
      .select()
      .from(mediaDeletion)
      .where(and(eq(mediaDeletion.r2Key, key), eq(mediaDeletion.requestId, `book-pdf:${id}`)));
    expect(queued).toHaveLength(1);
    expect(queued[0]?.familyId).toBe(ids.famA);
  });
});
