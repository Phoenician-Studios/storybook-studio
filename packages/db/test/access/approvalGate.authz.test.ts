import type { Actor } from "@storybook-studio/policy";
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  AccessDeniedError,
  approveBook,
  BookChangedError,
  BookNotPrintReadyError,
  getBook,
  getBookForReading,
  InvalidInputError,
  setBookContributor,
  setBookMode,
  submitBookForReview,
  updateBookTitle,
  updateCoverText,
  updatePageLayout,
  updatePageText,
  type AccessContext,
  type Database,
  type MediaBucket,
} from "../../src/access";
import { aiUseFeatures, aiUseLog, aiVersion, asset, auditLog, book, childProfile, contributor, cover, moderationFlag, page, theme } from "../../src/schema";
import { creditReadFeatures } from "../../src/access/aiVersions";
import { localD1 } from "./d1";
import { actors, grant, ids, parent, revoke, seed } from "./seed";
import { expectNoText } from "./noContent";

// The parent approval gate (SS-96), against a local D1 and R2: a book moves
// draft → review (`submitBookForReview`, the child or the parent) → approved
// (`approveBook`, the parent with the grown-up PIN, only after the release
// check and the print checks pass). Approval is audited with IDs only. Any
// change to what the book prints afterwards, by whatever path, sends it back
// to review (the triggers in 0024_add_book_content_revision.sql).
//
// Synthetic data only: made-up words, and "pictures" that are bare PNG headers.

let db: Database;
let bucket: MediaBucket;
let dispose: () => Promise<void>;
const as = (actor: Actor): AccessContext => ({ db, actor });
const admin: Actor = { kind: "admin", staffId: "staff-1" };
const parentAPin = parent(ids.parentA, ids.famA, true);
const parentCPin = parent(ids.parentC, ids.famC, true);
const hardcover = "hardcover_8_5x8_5" as const;

const bookRow = async () => (await db.select({ status: book.status, revision: book.contentRevision }).from(book).where(eq(book.id, ids.bookA)))[0];
const status = async () => (await bookRow())?.status;
const approvals = () => db.select().from(auditLog).where(and(eq(auditLog.action, "book.approve"), eq(auditLog.resourceType, "book")));
const auditCount = async () => (await db.select({ id: auditLog.id }).from(auditLog)).length;
const setStatus = (s: "draft" | "review" | "approved" | "printed") => db.update(book).set({ status: s }).where(eq(book.id, ids.bookA));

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

const be32 = (n: number) => [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255];
const pngHeader = (w: number, h: number) =>
  new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, ...be32(w), ...be32(h), 8, 6, 0, 0, 0, 0, 0, 0, 0]);

async function picture(id: string, w: number, h: number): Promise<void> {
  const r2Key = `media/${crypto.randomUUID()}`;
  await db.insert(asset).values({ id, familyId: ids.famA, bookId: ids.bookA, kind: "drawing", status: "ready", r2Key, contentType: "image/png" });
  await bucket.put(r2Key, pngHeader(w, h).slice().buffer, { httpMetadata: { contentType: "image/png" }, onlyIf: { etagDoesNotMatch: "*" } });
}

beforeAll(async () => {
  ({ db, bucket, dispose } = await localD1());
  await seed(db);
}, 60_000);

afterAll(async () => {
  await dispose();
});

beforeEach(async () => {
  await db.delete(moderationFlag);
  await db.delete(aiVersion);
  await db.delete(aiUseLog);
  await db.delete(theme);
  await db.delete(cover);
  await db.delete(page).where(and(eq(page.bookId, ids.bookA), eq(page.position, 2)));
  await db.update(page).set({ drawingAssetId: null, layout: "picture_top" }).where(eq(page.bookId, ids.bookA));
  await db.update(page).set({ text: "Synthetic child text" }).where(eq(page.id, ids.childPage));
  await db.delete(asset).where(eq(asset.bookId, ids.bookA));
  await db.update(childProfile).set({ nickname: "Kid A", ageBand: "5-8" }).where(eq(childProfile.id, ids.childA));
  await db.update(childProfile).set({ nickname: "Kid S" }).where(eq(childProfile.id, ids.siblingA));
  await db.update(page).set({ illustratorContributorId: null }).where(eq(page.bookId, ids.bookA));
  await db.delete(contributor).where(and(eq(contributor.bookId, ids.bookA), eq(contributor.childProfileId, ids.siblingA)));
  await db.update(book).set({ status: "draft", title: "Synthetic Book A", reviewHold: null, originalArtSpread: false }).where(eq(book.id, ids.bookA));
});

describe("submitBookForReview", () => {
  it("lets the child who works on the book send it for approval, draft to review", async () => {
    expect((await submitBookForReview(as(actors.childA), ids.bookA)).status).toBe("review");
    expect(await status()).toBe("review");
  });

  it("lets the family's parent send it too, and changes nothing once it is in review or approved", async () => {
    expect((await submitBookForReview(as(actors.parentA), ids.bookA)).status).toBe("review");
    expect((await submitBookForReview(as(actors.parentA), ids.bookA)).status).toBe("review");
    await setStatus("approved");
    expect((await submitBookForReview(as(actors.childA), ids.bookA)).status).toBe("approved");
  });

  it("refuses a printed book", async () => {
    await setStatus("printed");
    await expect(submitBookForReview(as(actors.parentA), ids.bookA)).rejects.toBeInstanceOf(InvalidInputError);
    expect(await status()).toBe("printed");
  });

  it("denies a child who isn't on the book, co-authors, other families, staff and a family without consent", async () => {
    await expectDenied(() => submitBookForReview(as(actors.siblingA), ids.bookA), "not_a_contributor");
    await expectDenied(() => submitBookForReview(as(actors.coAuthorB), ids.bookA), "co_author_not_allowed");
    await expectDenied(() => submitBookForReview(as(actors.parentC), ids.bookA), "outside_family");
    await expectDenied(() => submitBookForReview(as(actors.childB), ids.bookA), "outside_family");
    await expectDenied(() => submitBookForReview(as(admin), ids.bookA), "staff_not_allowed");
    await expectDenied(() => submitBookForReview(as(actors.parentA), "no-such-book"), "not_found");
    await revoke(db, ids.famA, "vpc", ids.parentA);
    try {
      await expectDenied(() => submitBookForReview(as(actors.parentA), ids.bookA), "consent_required");
    } finally {
      await grant(db, ids.famA, ["vpc"], ids.parentA);
    }
    expect(await status()).toBe("draft");
  });
});

describe("approveBook: the parent approval gate", () => {
  it("approves a book in review with the grown-up PIN, and records it in the audit log with IDs only", async () => {
    await submitBookForReview(as(actors.childA), ids.bookA);
    const { revision } = (await bookRow()) ?? { revision: -1 };
    expect((await approveBook(as(parentAPin), bucket, ids.bookA, hardcover)).status).toBe("approved");

    const rows = await approvals();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      familyId: ids.famA,
      actorType: "parent",
      actorId: ids.parentA,
      resourceId: ids.bookA,
      metadata: { product: hardcover, contentRevision: revision },
    });
    expectNoText(rows, ["Synthetic child text", "Synthetic adult text", "Synthetic Book A"]);

    // Approving it again changes nothing and records nothing more.
    expect((await approveBook(as(parentAPin), bucket, ids.bookA, hardcover)).status).toBe("approved");
    expect(await approvals()).toHaveLength(1);
    await db.delete(auditLog).where(eq(auditLog.action, "book.approve"));
  });

  it("refuses a draft: a book reaches approval only through review", async () => {
    await expect(approveBook(as(parentAPin), bucket, ids.bookA, hardcover)).rejects.toBeInstanceOf(InvalidInputError);
    expect(await status()).toBe("draft");
    await setStatus("printed");
    await expect(approveBook(as(parentAPin), bucket, ids.bookA, hardcover)).rejects.toBeInstanceOf(InvalidInputError);
    expect(await approvals()).toHaveLength(0);
  });

  it("refuses while the print checks have a blocking issue, and says which", async () => {
    // 100 px across a whole 8.75 in page is far below 150 DPI: it would print blurred.
    await picture("blurry", 100, 100);
    await db.update(page).set({ drawingAssetId: "blurry" }).where(eq(page.id, ids.childPage));
    await submitBookForReview(as(actors.childA), ids.bookA);
    const error = await approveBook(as(parentAPin), bucket, ids.bookA, hardcover).then(
      () => null,
      (e: unknown) => e,
    );
    expect(error).toBeInstanceOf(BookNotPrintReadyError);
    expect((error as BookNotPrintReadyError).result.issues).toContainEqual(expect.objectContaining({ code: "very_low_resolution", severity: "blocking", page: 1 }));
    expect(await status()).toBe("review");
    expect(await approvals()).toHaveLength(0);

    // A sharp enough picture passes.
    await picture("sharp", 2625, 2625);
    await db.update(page).set({ drawingAssetId: "sharp" }).where(eq(page.id, ids.childPage));
    expect((await approveBook(as(parentAPin), bucket, ids.bookA, hardcover)).status).toBe("approved");
    await db.delete(auditLog).where(eq(auditLog.action, "book.approve"));
  });

  describe("the Original art spread (SS-131)", () => {
    const spreadChoice = async () => (await db.select({ on: book.originalArtSpread }).from(book).where(eq(book.id, ids.bookA)))[0]?.on;
    // Page 1 prints a chosen AI version; its kept original goes in the spread.
    async function aiOnPageOne(originalPx: number): Promise<void> {
      await picture("orig", originalPx, originalPx);
      await picture("ai", 4096, 4096);
      await db.update(page).set({ drawingAssetId: "orig" }).where(eq(page.id, ids.childPage));
      const t = new Date();
      await db.insert(aiVersion).values({ familyId: ids.famA, bookId: ids.bookA, pageId: ids.childPage, slot: "drawing", assetId: "ai", sourceAssetId: "orig", feature: "magic_polish", provider: "synthetic", model: "synthetic-model", generatedAt: t, chosenAt: t, idleSince: t });
    }

    it("stores the grown-up's choice with the approval, and audits it with IDs only", async () => {
      await aiOnPageOne(2625);
      await submitBookForReview(as(actors.childA), ids.bookA);
      expect((await approveBook(as(parentAPin), bucket, ids.bookA, hardcover, { originalArt: true })).status).toBe("approved");
      expect(await spreadChoice()).toBe(true);
      // The family reads the choice back: the print checks, the flipbook preview and the viewer show the spread.
      expect((await getBook(as(actors.parentA), ids.bookA)).originalArtSpread).toBe(true);
      expect((await getBookForReading(as(actors.childA), ids.bookA)).originalArtSpread).toBe(true);
      expect((await approvals())[0]?.metadata).toMatchObject({ product: hardcover, originalArt: true });
      await db.delete(auditLog).where(eq(auditLog.action, "book.approve"));

      await db.delete(auditLog).where(eq(auditLog.action, "book.approve"));
    });

    // Regression (Codex review on PR #118): a book sent back to review without an edit (a staff
    // decision) and approved again with the other choice kept its revision, so the parent's PDF,
    // kept by revision, still showed the old choice.
    it("moves the content revision on when the choice changes, and only then", async () => {
      await aiOnPageOne(2625);
      await submitBookForReview(as(actors.childA), ids.bookA);
      const start = (await bookRow())?.revision ?? -1;
      // The stored choice starts as "no": approving with "no" keeps the revision.
      await approveBook(as(parentAPin), bucket, ids.bookA, hardcover);
      expect((await bookRow())?.revision).toBe(start);

      // Back to review with no edit, as a staff decision does it; approved again with the spread.
      await setStatus("review");
      await approveBook(as(parentAPin), bucket, ids.bookA, hardcover, { originalArt: true });
      expect(await spreadChoice()).toBe(true);
      expect((await bookRow())?.revision).toBe(start + 1);
      // The audit row names the revision the checks ran on.
      expect((await approvals()).at(-1)?.metadata).toMatchObject({ contentRevision: start, originalArt: true });

      // The same choice again keeps it; leaving it out moves it on again.
      await setStatus("review");
      await approveBook(as(parentAPin), bucket, ids.bookA, hardcover, { originalArt: true });
      expect((await bookRow())?.revision).toBe(start + 1);
      await setStatus("review");
      await approveBook(as(parentAPin), bucket, ids.bookA, hardcover);
      expect(await spreadChoice()).toBe(false);
      expect((await bookRow())?.revision).toBe(start + 2);
      await db.delete(auditLog).where(eq(auditLog.action, "book.approve"));
    });

    it("checks the originals only when the spread is chosen", async () => {
      // 120 px is far too small for its place in the spread, but without the spread it never prints.
      await aiOnPageOne(120);
      await submitBookForReview(as(actors.childA), ids.bookA);
      const error = await approveBook(as(parentAPin), bucket, ids.bookA, hardcover, { originalArt: true }).then(
        () => null,
        (e: unknown) => e,
      );
      expect(error).toBeInstanceOf(BookNotPrintReadyError);
      expect((error as BookNotPrintReadyError).result.issues).toContainEqual(expect.objectContaining({ code: "very_low_resolution", page: 1, part: "original_art" }));
      expect(await status()).toBe("review");
      expect(await spreadChoice()).toBe(false);

      expect((await approveBook(as(parentAPin), bucket, ids.bookA, hardcover)).status).toBe("approved");
      await db.delete(auditLog).where(eq(auditLog.action, "book.approve"));
    });
  });

  it("refuses when the book changes while the gate checks it", async () => {
    await submitBookForReview(as(actors.childA), ids.bookA);
    // Every batch the gate sends is preceded by a save from another device.
    let n = 0;
    const racing = new Proxy(db, {
      get(target, key, receiver) {
        if (key !== "batch") return Reflect.get(target, key, receiver) as unknown;
        return async (...args: Parameters<Database["batch"]>) => {
          n += 1;
          await db.update(page).set({ text: `Synthetic words, save ${n}` }).where(eq(page.id, ids.childPage));
          return target.batch(...args);
        };
      },
    });
    await expect(approveBook({ db: racing, actor: parentAPin }, bucket, ids.bookA, hardcover)).rejects.toBeInstanceOf(BookChangedError);
    expect(await status()).toBe("review");
    expect(await approvals()).toHaveLength(0);
  });

  it("refuses when a clean edit lands during the release check itself", async () => {
    await submitBookForReview(as(actors.childA), ids.bookA);
    // The first batch the gate sends is the release check's read of the text;
    // a clean save from another device lands just before it, once.
    let saved = false;
    const racing = new Proxy(db, {
      get(target, key, receiver) {
        if (key !== "batch") return Reflect.get(target, key, receiver) as unknown;
        return async (...args: Parameters<Database["batch"]>) => {
          if (!saved) {
            saved = true;
            await db.update(page).set({ text: "Synthetic words from another device" }).where(eq(page.id, ids.childPage));
          }
          return target.batch(...args);
        };
      },
    });
    await expect(approveBook({ db: racing, actor: parentAPin }, bucket, ids.bookA, hardcover)).rejects.toBeInstanceOf(BookChangedError);
    expect(saved).toBe(true);
    expect(await status()).toBe("review");
    expect(await approvals()).toHaveLength(0);
  });

  it("denies without the grown-up PIN, to children, co-authors, other families and staff, without consent, and changes nothing", async () => {
    await submitBookForReview(as(actors.childA), ids.bookA);
    await expectDenied(() => approveBook(as(actors.parentA), bucket, ids.bookA, hardcover), "grown_up_pin_required");
    await expectDenied(() => approveBook(as(actors.childA), bucket, ids.bookA, hardcover), "child_not_allowed");
    await expectDenied(() => approveBook(as(actors.coAuthorB), bucket, ids.bookA, hardcover), "co_author_not_allowed");
    await expectDenied(() => approveBook(as(parentCPin), bucket, ids.bookA, hardcover), "outside_family");
    await expectDenied(() => approveBook(as(admin), bucket, ids.bookA, hardcover), "staff_not_allowed");
    await expectDenied(() => approveBook(as(parentAPin), bucket, "no-such-book", hardcover), "not_found");
    await revoke(db, ids.famA, "vpc", ids.parentA);
    try {
      await expectDenied(() => approveBook(as(parentAPin), bucket, ids.bookA, hardcover), "consent_required");
    } finally {
      await grant(db, ids.famA, ["vpc"], ids.parentA);
    }
    expect(await status()).toBe("review");
    expect(await approvals()).toHaveLength(0);
  });
});

describe("any change after approval sends the book back to review", () => {
  async function approved(): Promise<number> {
    await submitBookForReview(as(actors.childA), ids.bookA);
    await approveBook(as(parentAPin), bucket, ids.bookA, hardcover);
    expect(await status()).toBe("approved");
    return (await bookRow())?.revision ?? -1;
  }

  const changes: readonly [string, () => Promise<unknown>][] = [
    ["the child's words", () => updatePageText(as(actors.childA), ids.childPage, "Synthetic new words")],
    ["a page layout", () => updatePageLayout(as(actors.parentA), ids.childPage, "full_bleed")],
    ["the book's title", () => updateBookTitle(as(actors.parentA), ids.bookA, "Synthetic Book A, again")],
    ["the cover text", () => updateCoverText(as(actors.parentA), ids.bookA, { dedication: "For a synthetic reader" })],
    ["a new page", () => db.insert(page).values({ bookId: ids.bookA, position: 2, text: "Synthetic extra page" })],
    ["a page's picture", async () => {
      await picture("new-drawing", 2625, 2625);
      await db.update(page).set({ drawingAssetId: "new-drawing" }).where(eq(page.id, ids.childPage));
    }],
    ["the theme", () => db.insert(theme).values({ bookId: ids.bookA, fontKey: "synthetic-font", paletteKey: "night_sky" })],
    ["a chosen AI version", async () => {
      await picture("ai-picture", 2625, 2625);
      await db.insert(aiVersion).values({ familyId: ids.famA, bookId: ids.bookA, pageId: ids.childPage, slot: "drawing", assetId: "ai-picture", feature: "magic_polish", provider: "synthetic", model: "synthetic", generatedAt: new Date(), idleSince: new Date() });
      await db.update(aiVersion).set({ chosenAt: new Date() }).where(eq(aiVersion.assetId, "ai-picture"));
    }],
    ["a page's credit", async () => {
      await setBookContributor(as(actors.parentA), ids.bookA, { kind: "child", childProfileId: ids.siblingA }, ["illustrator"]);
      const [sibling] = await db.select({ id: contributor.id }).from(contributor).where(and(eq(contributor.bookId, ids.bookA), eq(contributor.childProfileId, ids.siblingA)));
      await db.update(page).set({ illustratorContributorId: sibling?.id ?? null }).where(eq(page.id, ids.childPage));
    }],
    ["a contributing child's nickname", () => db.update(childProfile).set({ nickname: "Kid Z" }).where(eq(childProfile.id, ids.childA))],
    ["a contributing child's age band", () => db.update(childProfile).set({ ageBand: "9-12" }).where(eq(childProfile.id, ids.childA))],
  ];

  for (const [what, change] of changes) {
    it(`when ${what} changes`, async () => {
      const revision = await approved();
      await change();
      const after = await bookRow();
      expect(after?.status).toBe("review");
      expect(after?.revision).toBeGreaterThan(revision);
      await db.delete(auditLog).where(eq(auditLog.action, "book.approve"));
    });
  }

  const logUse = (feature: (typeof aiUseFeatures)[number], id = crypto.randomUUID()) =>
    db.insert(aiUseLog).values({ id, familyId: ids.famA, bookId: ids.bookA, pageId: ids.childPage, actorType: "child", childProfileId: ids.childA, feature, provider: "synthetic", model: "synthetic", occurredAt: new Date() });

  for (const feature of aiUseFeatures) {
    const credited = (creditReadFeatures as readonly string[]).includes(feature);
    it(`when ${feature} is first logged on a page: ${credited ? "the printed AI credit turns on" : "no change, it isn't in the logged credit"}`, async () => {
      const revision = await approved();
      await logUse(feature);
      const after = await bookRow();
      expect(after?.status).toBe(credited ? "review" : "approved");
      expect(after?.revision).toBe(credited ? revision + 1 : revision);
      await db.delete(auditLog).where(eq(auditLog.action, "book.approve"));
    });
  }

  it("not for more helper uses while the credit is on, but again when the last one goes", async () => {
    await logUse("story_coach", "00000000-0000-4000-8000-00000000ac01");
    const revision = await approved();
    await logUse("word_helper", "00000000-0000-4000-8000-00000000ac02");
    expect(await bookRow()).toEqual({ status: "approved", revision });
    await db.delete(aiUseLog).where(eq(aiUseLog.id, "00000000-0000-4000-8000-00000000ac01"));
    expect(await bookRow()).toEqual({ status: "approved", revision });
    await db.delete(aiUseLog).where(eq(aiUseLog.id, "00000000-0000-4000-8000-00000000ac02"));
    expect(await bookRow()).toEqual({ status: "review", revision: revision + 1 });
    await db.delete(auditLog).where(eq(auditLog.action, "book.approve"));
  });

  it("when a draft is first kept, though its draft call and other help were logged before, and when the last kept one goes (SS-240)", async () => {
    await logUse("story_coach");
    await logUse("story_draft");
    let revision = await approved();
    await logUse("page_draft");
    expect(await bookRow()).toEqual({ status: "approved", revision });
    await logUse("draft_kept", "00000000-0000-4000-8000-00000000ac03");
    expect(await bookRow()).toEqual({ status: "review", revision: revision + 1 });
    await db.delete(auditLog).where(eq(auditLog.action, "book.approve"));
    revision = await approved();
    await db.delete(aiUseLog).where(eq(aiUseLog.id, "00000000-0000-4000-8000-00000000ac03"));
    expect(await bookRow()).toEqual({ status: "review", revision: revision + 1 });
    await db.delete(auditLog).where(eq(auditLog.action, "book.approve"));
  });

  it("when the book moves into or out of parent mode, only once a draft was kept: its credit changes (SS-240)", async () => {
    let revision = await approved();
    try {
      await setBookMode(as(actors.parentA), ids.bookA, "parent");
      await setBookMode(as(actors.parentA), ids.bookA, "co");
      expect(await bookRow()).toEqual({ status: "approved", revision });
      await logUse("draft_kept");
      await db.delete(auditLog).where(eq(auditLog.action, "book.approve"));
      revision = await approved();
      await setBookMode(as(actors.parentA), ids.bookA, "kid");
      expect(await bookRow()).toEqual({ status: "approved", revision });
      await setBookMode(as(actors.parentA), ids.bookA, "parent");
      expect(await bookRow()).toEqual({ status: "review", revision: revision + 1 });
    } finally {
      await setBookMode(as(actors.parentA), ids.bookA, "co");
      await db.delete(auditLog).where(eq(auditLog.action, "book.approve"));
    }
  });

  it("but not when a save changes nothing, or something the book doesn't print", async () => {
    const revision = await approved();
    await updatePageText(as(actors.childA), ids.childPage, "Synthetic child text");
    await updateBookTitle(as(actors.parentA), ids.bookA, "Synthetic Book A");
    // Someone on the book with no page isn't printed (SS-92), nor is their nickname.
    await setBookContributor(as(actors.parentA), ids.bookA, { kind: "child", childProfileId: ids.siblingA }, ["writer"]);
    await db.update(childProfile).set({ nickname: "Kid T" }).where(eq(childProfile.id, ids.siblingA));
    // An AI version nobody chose isn't in the book.
    await picture("unchosen", 2625, 2625);
    await db.insert(aiVersion).values({ familyId: ids.famA, bookId: ids.bookA, pageId: ids.childPage, slot: "drawing", assetId: "unchosen", feature: "magic_polish", provider: "synthetic", model: "synthetic", generatedAt: new Date(), idleSince: new Date() });
    expect(await bookRow()).toEqual({ status: "approved", revision });
    await db.delete(auditLog).where(eq(auditLog.action, "book.approve"));
  });

  it("counts changes in review too, and leaves a printed book's status alone", async () => {
    await submitBookForReview(as(actors.childA), ids.bookA);
    const revision = (await bookRow())?.revision ?? -1;
    await updatePageText(as(actors.childA), ids.childPage, "Synthetic words in review");
    expect(await bookRow()).toEqual({ status: "review", revision: revision + 1 });
    await setStatus("printed");
    await updatePageText(as(actors.childA), ids.childPage, "Synthetic words after print");
    expect(await bookRow()).toEqual({ status: "printed", revision: revision + 2 });
  });

  it("leaves other books alone", async () => {
    await approved();
    const [other] = await db.select({ status: book.status, revision: book.contentRevision }).from(book).where(eq(book.id, ids.bookA2));
    await updatePageText(as(actors.childA), ids.childPage, "Synthetic words for book A only");
    expect(await db.select({ status: book.status, revision: book.contentRevision }).from(book).where(eq(book.id, ids.bookA2))).toEqual([other]);
    await db.delete(auditLog).where(eq(auditLog.action, "book.approve"));
  });
});
