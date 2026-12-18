import { type Actor, type SystemActor } from "@storybook-studio/policy";
import { eq, inArray } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  AccessDeniedError,
  createChildDataArchive,
  createPaperDrawingUpload,
  deleteChildProfile,
  deletePaperDrawing,
  DeletionOnHoldError,
  InvalidInputError,
  listPaperDrawings,
  maxPaperDrawingBytes,
  maxPaperDrawingsPerBook,
  PaperDrawingUploadsOffError,
  paperDrawingUploadOpen,
  processPaperDrawing,
  purgeRawUploads,
  readSignedMedia,
  setPageDrawing,
  writeSignedMedia,
  type AccessContext,
  type Database,
  type ImageBytes,
  type MediaBucket,
  type MediaContext,
  type PaperDrawingProcessor,
} from "../../src/access";
import { asset, auditLog, book, childProfile, family, mediaDeletion, moderationFlag, page, paperDrawing } from "../../src/schema";
import { contains, markers, syntheticJpeg, syntheticPng } from "../imageFixtures";
import { localD1 } from "./d1";
import { actors, ids, parent, seed } from "./seed";

// Photos of paper drawings (SS-74), against a local D1 and R2: registering
// an upload (VPC, page.illustrate, asset.upload), processing it (metadata
// removed before the processor sees it, the original kept, the cleaned-up
// picture made only at AI level Light or Full, both held for moderation,
// the raw upload deleted), listing (no URL until moderation passes),
// deleting, child deletion and the nightly raw-upload rule. Synthetic bytes
// and a fake processor only; nothing detects faces.

let db: Database;
let bucket: MediaBucket;
let dispose: () => Promise<void>;
const secret = btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32))));
let now = Date.UTC(2026, 11, 1);
const media = (): MediaContext => ({ bucket, signingSecret: secret, now: () => now });
const as = (actor: Actor): AccessContext => ({ db, actor });
const retentionJob: SystemActor = { kind: "system", job: "retention" };
const hour = 3_600_000;
/** Photo upload open for every family (the boundary's flag and binding check). */
const open = async () => true;
/** The same processor for every family. */
const fixed = (processor: PaperDrawingProcessor) => async () => processor;
const photo = syntheticJpeg(6);
const jpeg = { contentType: "image/jpeg", byteSize: photo.byteLength };

const bookN = "book-n";
const pageN = "page-n";

/** A processor double: records what it was given, returns it as the original and a PNG as the cleaned-up picture. */
function fakeProcessor(cleanedOutput: ImageBytes = { bytes: syntheticPng(), contentType: "image/png" }) {
  const calls: { bytes: Uint8Array; contentType: string; orientation: number; cleanUp: boolean }[] = [];
  const processor: PaperDrawingProcessor = {
    async process(input, options) {
      calls.push({ bytes: input.bytes, contentType: input.contentType, orientation: input.orientation, cleanUp: options.cleanUp });
      return { original: { bytes: input.bytes, contentType: input.contentType }, cleaned: options.cleanUp ? cleanedOutput : null };
    },
  };
  return { processor, calls };
}

const failingProcessor: PaperDrawingProcessor = {
  async process() {
    throw new Error("clean-up failed");
  },
};

function tokenOf(url: string): string {
  expect(url.startsWith("/media/")).toBe(true);
  return url.slice("/media/".length);
}

function bodyOf(bytes: Uint8Array): ReadableStream<Uint8Array> {
  return new ReadableStream({
    start(controller) {
      controller.enqueue(bytes);
      controller.close();
    },
  });
}

async function expectDenied(run: () => Promise<unknown>, reason?: string) {
  const before = (await db.select({ id: auditLog.id }).from(auditLog)).length;
  const error = await run().then(
    () => null,
    (e: unknown) => e,
  );
  expect(error).toBeInstanceOf(AccessDeniedError);
  if (reason) expect((error as AccessDeniedError).reason).toBe(reason);
  expect((await db.select({ id: auditLog.id }).from(auditLog)).length).toBe(before + 1);
}

/** Register and upload a photo as `actor`, and return the paper drawing's ID. */
async function uploaded(actor: Actor, bytes: Uint8Array = photo, pageId: string = ids.childPage): Promise<string> {
  const ticket = await createPaperDrawingUpload(as(actor), media(), pageId, { contentType: "image/jpeg", byteSize: bytes.byteLength }, open);
  const stored = await writeSignedMedia(db, media(), tokenOf(ticket.url), { contentType: "image/jpeg", contentLength: bytes.byteLength, body: bodyOf(bytes) });
  expect(stored.ok).toBe(true);
  return ticket.paperDrawingId;
}

async function rowOf(id: string) {
  return (await db.select().from(paperDrawing).where(eq(paperDrawing.id, id)))[0];
}

async function assetOf(id: string | null | undefined) {
  return id ? (await db.select().from(asset).where(eq(asset.id, id)))[0] : undefined;
}

async function objectBytes(key: string): Promise<Uint8Array | null> {
  const object = await bucket.get(key);
  return object ? new Uint8Array(await new Response(object.body).arrayBuffer()) : null;
}

beforeAll(async () => {
  ({ db, bucket, dispose } = await localD1());
  await seed(db);
  await db.insert(book).values({ id: bookN, familyId: ids.famNoConsent, title: "Synthetic Book N", mode: "parent" });
  await db.insert(page).values({ id: pageN, bookId: bookN, position: 0 });
});

afterAll(async () => {
  await dispose();
});

beforeEach(async () => {
  now = Date.UTC(2026, 11, 1);
  await db.delete(paperDrawing);
  await db.delete(asset);
  await db.delete(mediaDeletion);
  await db.update(family).set({ legalHold: false });
  await db.update(page).set({ illustratorContributorId: null, drawingAssetId: null });
  await db.update(childProfile).set({ aiLevel: "light" });
});

describe("createPaperDrawingUpload (page.illustrate and asset.upload)", () => {
  it("registers a raw upload: kind upload under raw/, held, deleted within a day", async () => {
    const ticket = await createPaperDrawingUpload(as(actors.childA), media(), ids.childPage, jpeg, open);
    expect(ticket.expiresAt.getTime() - now).toBeLessThanOrEqual(5 * 60_000);
    const row = await rowOf(ticket.paperDrawingId);
    expect(row).toMatchObject({ familyId: ids.famA, bookId: ids.bookA, childProfileId: ids.childA, originalAssetId: null, cleanedAssetId: null });
    const raw = await assetOf(row?.rawAssetId);
    expect(raw).toMatchObject({ kind: "upload", status: "pending", moderationStatus: "held", createdByChildProfileId: ids.childA, contentType: "image/jpeg" });
    expect(raw!.r2Key).toMatch(/^raw\/[0-9a-f-]{36}$/);
    expect(raw!.deleteAfter!.getTime()).toBe(now + 24 * hour);
    // Not listed until it is processed.
    expect(await listPaperDrawings(as(actors.parentA), media(), ids.bookA)).toEqual([]);
  });

  it("files a grown-up's upload under the child credited with the page's picture", async () => {
    await db.update(page).set({ illustratorContributorId: "contrib-child-a-illustrator" }).where(eq(page.id, ids.childPage));
    const ticket = await createPaperDrawingUpload(as(actors.parentA), media(), ids.childPage, jpeg, open);
    expect(await rowOf(ticket.paperDrawingId)).toMatchObject({ childProfileId: ids.childA });
  });

  it("refuses before verifiable parental consent", async () => {
    await expectDenied(() => createPaperDrawingUpload(as(actors.parentN), media(), pageN, jpeg, open), "consent_required");
    expect(await db.select().from(paperDrawing)).toEqual([]);
  });

  it("refuses another family, a child without the illustrator role, a co-author on someone else's page, and a missing page", async () => {
    await expectDenied(() => createPaperDrawingUpload(as(actors.parentC), media(), ids.childPage, jpeg, open), "outside_family");
    await expectDenied(() => createPaperDrawingUpload(as(actors.childB), media(), ids.childPage, jpeg, open), "outside_family");
    await expectDenied(() => createPaperDrawingUpload(as(actors.siblingA), media(), ids.childPage, jpeg, open));
    await expectDenied(() => createPaperDrawingUpload(as(actors.coAuthorB), media(), ids.childPage, jpeg, open));
    await expectDenied(() => createPaperDrawingUpload(as(actors.parentA), media(), "page-missing", jpeg, open));
    expect(await db.select().from(asset)).toEqual([]);
  });

  it("refuses staff and system actors", async () => {
    await expectDenied(() => createPaperDrawingUpload(as({ kind: "admin", staffId: "staff-1" }), media(), ids.childPage, jpeg, open));
    await expectDenied(() => createPaperDrawingUpload(as(retentionJob), media(), ids.childPage, jpeg, open), "system_not_allowed");
  });

  it("takes PNG, JPEG or WebP within the size limit, never SVG", async () => {
    for (const bad of [
      { contentType: "image/svg+xml", byteSize: 10 },
      { contentType: "image/heic", byteSize: 10 },
      { contentType: "image/jpeg", byteSize: 0 },
      { contentType: "image/jpeg", byteSize: maxPaperDrawingBytes + 1 },
    ]) {
      await expect(createPaperDrawingUpload(as(actors.childA), media(), ids.childPage, bad, open)).rejects.toBeInstanceOf(InvalidInputError);
    }
    expect(await db.select().from(asset)).toEqual([]);
  });

  it("stops at the book's limit and writes nothing past it", async () => {
    for (let i = 0; i < maxPaperDrawingsPerBook; i++) {
      await db.insert(paperDrawing).values({ id: crypto.randomUUID(), familyId: ids.famA, bookId: ids.bookA });
    }
    await expect(createPaperDrawingUpload(as(actors.childA), media(), ids.childPage, jpeg, open)).rejects.toBeInstanceOf(InvalidInputError);
    expect(await db.select().from(asset)).toEqual([]);
    expect(await db.select().from(paperDrawing)).toHaveLength(maxPaperDrawingsPerBook);
  });
});

describe("processPaperDrawing (the uploader, asset.upload)", () => {
  it("removes the metadata before the processor sees the photo, keeps the original and the cleaned-up picture held, and deletes the raw upload", async () => {
    const id = await uploaded(actors.childA);
    const rawKey = (await assetOf((await rowOf(id))?.rawAssetId))!.r2Key;
    const { processor, calls } = fakeProcessor();

    const result = await processPaperDrawing(as(actors.childA), media(), fixed(processor), id);

    // The processor got the photo without EXIF (GPS, camera), XMP or comments, and the orientation to turn it upright.
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({ contentType: "image/jpeg", orientation: 6, cleanUp: true });
    for (const m of Object.values(markers)) expect(contains(calls[0]!.bytes, m)).toBe(false);

    const row = await rowOf(id);
    expect(row).toMatchObject({ rawAssetId: null });
    expect(row?.processedAt).not.toBeNull();
    const original = await assetOf(row?.originalAssetId);
    const cleaned = await assetOf(row?.cleanedAssetId);
    for (const file of [original, cleaned]) {
      // The child's drawings, hidden until image moderation passes them (SS-107).
      expect(file).toMatchObject({ kind: "drawing", status: "ready", moderationStatus: "held", bookId: ids.bookA, createdByChildProfileId: ids.childA });
      expect(file!.r2Key).toMatch(/^media\/[0-9a-f-]{36}$/);
      const stored = await objectBytes(file!.r2Key);
      expect(stored).not.toBeNull();
      for (const m of Object.values(markers)) expect(contains(stored!, m)).toBe(false);
    }
    expect(result.storedAssetIds).toEqual([original!.id, cleaned!.id]);
    expect(result.view).toMatchObject({ id, original: { url: null, hidden: true }, cleaned: { url: null, hidden: true }, canRemove: true });

    // The raw upload is gone, row and object.
    expect(await db.select().from(asset).where(eq(asset.kind, "upload"))).toEqual([]);
    expect(await bucket.get(rawKey)).toBeNull();
  });

  it("keeps only the original when the child's AI level is Off", async () => {
    await db.update(childProfile).set({ aiLevel: "off" }).where(eq(childProfile.id, ids.childA));
    const id = await uploaded(actors.childA);
    const { processor, calls } = fakeProcessor();
    const result = await processPaperDrawing(as(actors.childA), media(), fixed(processor), id);
    expect(calls[0]?.cleanUp).toBe(false);
    expect(result.view.cleaned).toBeNull();
    expect((await rowOf(id))?.cleanedAssetId).toBeNull();
    expect(result.storedAssetIds).toHaveLength(1);
  });

  it("checks the AI level of the child the drawing is filed under, for a grown-up's upload", async () => {
    await db.update(page).set({ illustratorContributorId: "contrib-child-a-illustrator" }).where(eq(page.id, ids.childPage));
    await db.update(childProfile).set({ aiLevel: "off" }).where(eq(childProfile.id, ids.childA));
    const id = await uploaded(actors.parentA);
    const { processor, calls } = fakeProcessor();
    await processPaperDrawing(as(actors.parentA), media(), fixed(processor), id);
    expect(calls[0]?.cleanUp).toBe(false);
  });

  it("follows the lowest AI level of the book's children too: a grown-up's upload with no child credited still isn't cleaned up when a child on the book is Off (code-review, PR #88)", async () => {
    await db.update(childProfile).set({ aiLevel: "off" }).where(eq(childProfile.id, ids.childA));
    const id = await uploaded(actors.parentA, photo, ids.coAuthorPage);
    expect((await rowOf(id))?.childProfileId).toBeNull();
    const { processor, calls } = fakeProcessor();
    await processPaperDrawing(as(actors.parentA), media(), fixed(processor), id);
    expect(calls[0]?.cleanUp).toBe(false);
  });

  it("removes metadata from what the processor returns, too", async () => {
    const id = await uploaded(actors.childA);
    const { processor } = fakeProcessor({ bytes: syntheticJpeg(1), contentType: "image/jpeg" });
    await processPaperDrawing(as(actors.childA), media(), fixed(processor), id);
    const cleaned = await assetOf((await rowOf(id))?.cleanedAssetId);
    const stored = await objectBytes(cleaned!.r2Key);
    for (const m of Object.values(markers)) expect(contains(stored!, m)).toBe(false);
  });

  it("is only for whoever uploaded it, and only once", async () => {
    const id = await uploaded(actors.childA);
    const { processor, calls } = fakeProcessor();
    await expect(processPaperDrawing(as(actors.parentA), media(), fixed(processor), id)).rejects.toBeInstanceOf(InvalidInputError);
    const first = await processPaperDrawing(as(actors.childA), media(), fixed(processor), id);
    // A repeat processes nothing again, and hands back the pictures still held so moderation can be retried (Codex, PR #88).
    const again = await processPaperDrawing(as(actors.childA), media(), fixed(processor), id);
    expect(again.storedAssetIds).toEqual(first.storedAssetIds);
    expect(calls).toHaveLength(1);
    await db.update(asset).set({ moderationStatus: "passed" }).where(eq(asset.id, first.storedAssetIds[0]!));
    expect((await processPaperDrawing(as(actors.childA), media(), fixed(processor), id)).storedAssetIds).toEqual([first.storedAssetIds[1]]);
  });

  it("lists the held pictures awaiting moderation only to those who may send them (the uploader, the parent)", async () => {
    const id = await uploaded(actors.childA);
    const { storedAssetIds } = await processPaperDrawing(as(actors.childA), media(), fixed(fakeProcessor().processor), id);
    expect((await listPaperDrawings(as(actors.parentA), media(), ids.bookA))[0]?.awaitingModeration).toEqual(storedAssetIds);
    expect((await listPaperDrawings(as(actors.childA), media(), ids.bookA))[0]?.awaitingModeration).toEqual(storedAssetIds);
    expect((await listPaperDrawings(as(actors.siblingA), media(), ids.bookA))[0]?.awaitingModeration).toEqual([]);
    expect((await listPaperDrawings(as(actors.coAuthorB), media(), ids.bookA))[0]?.awaitingModeration).toEqual([]);
  });

  it("leaves nothing behind when the drawing is deleted while it is being processed (Codex, PR #88)", async () => {
    const id = await uploaded(actors.childA);
    const written: string[] = [];
    const racing: PaperDrawingProcessor = {
      async process(input) {
        await deletePaperDrawing(as(actors.parentA), bucket, id);
        return { original: { bytes: input.bytes, contentType: input.contentType }, cleaned: { bytes: syntheticPng(), contentType: "image/png" } };
      },
    };
    const watched: MediaBucket = {
      get: (k, o) => bucket.get(k, o),
      delete: (k) => bucket.delete(k),
      put: async (k, v, o) => {
        written.push(k);
        return bucket.put(k, v, o);
      },
    };
    await expect(processPaperDrawing(as(actors.childA), { ...media(), bucket: watched }, fixed(racing), id)).rejects.toBeInstanceOf(InvalidInputError);
    expect(await rowOf(id)).toBeUndefined();
    expect(await db.select().from(asset)).toEqual([]);
    expect(written).toHaveLength(2);
    for (const key of written) expect(await bucket.get(key)).toBeNull();
  });

  it("refuses another family, a missing drawing and system actors", async () => {
    const id = await uploaded(actors.childA);
    const { processor } = fakeProcessor();
    await expectDenied(() => processPaperDrawing(as(actors.parentC), media(), fixed(processor), id), "outside_family");
    await expectDenied(() => processPaperDrawing(as(actors.childB), media(), fixed(processor), id), "outside_family");
    await expectDenied(() => processPaperDrawing(as(actors.parentA), media(), fixed(processor), "paper-missing"));
    await expectDenied(() => processPaperDrawing(as(retentionJob), media(), fixed(processor), id), "system_not_allowed");
  });

  it("refuses after consent is withdrawn", async () => {
    const id = await uploaded(actors.childA);
    const { processor } = fakeProcessor();
    const { revoke } = await import("./seed");
    await revoke(db, ids.famA, "vpc", ids.parentA);
    try {
      await expectDenied(() => processPaperDrawing(as(actors.childA), media(), fixed(processor), id), "consent_required");
    } finally {
      const { grant } = await import("./seed");
      await grant(db, ids.famA, ["vpc"], ids.parentA);
    }
  });

  it("waits for the bytes", async () => {
    const ticket = await createPaperDrawingUpload(as(actors.childA), media(), ids.childPage, jpeg, open);
    const { processor } = fakeProcessor();
    await expect(processPaperDrawing(as(actors.childA), media(), fixed(processor), ticket.paperDrawingId)).rejects.toBeInstanceOf(InvalidInputError);
  });

  it("deletes a photo it can't read, and one the processor fails on", async () => {
    const notJpeg = await uploaded(actors.childA, syntheticPng());
    const { processor, calls } = fakeProcessor();
    await expect(processPaperDrawing(as(actors.childA), media(), fixed(processor), notJpeg)).rejects.toBeInstanceOf(InvalidInputError);
    expect(calls).toEqual([]);
    expect(await rowOf(notJpeg)).toBeUndefined();

    const failing = await uploaded(actors.childA);
    await expect(processPaperDrawing(as(actors.childA), media(), fixed(failingProcessor), failing)).rejects.toThrow("clean-up failed");
    expect(await rowOf(failing)).toBeUndefined();
    expect(await db.select().from(asset)).toEqual([]);
  });
});

describe("the upload gate is the book's family's (code-review, PR #88)", () => {
  it("asks for the book's family, and refuses when upload is off there", async () => {
    const asked: string[] = [];
    const offForA = async (familyId: string) => {
      asked.push(familyId);
      return familyId !== ids.famA;
    };
    await expect(createPaperDrawingUpload(as(actors.parentA), media(), ids.coAuthorPage, jpeg, offForA)).rejects.toBeInstanceOf(PaperDrawingUploadsOffError);
    expect(asked).toEqual([ids.famA]);
    expect(await db.select().from(paperDrawing)).toEqual([]);
  });

  it("processing asks for the book's family's processor, and leaves the upload while it is off", async () => {
    const id = await uploaded(actors.childA);
    const asked: string[] = [];
    const off = async (familyId: string) => {
      asked.push(familyId);
      return null;
    };
    await expect(processPaperDrawing(as(actors.childA), media(), off, id)).rejects.toBeInstanceOf(PaperDrawingUploadsOffError);
    expect(asked).toEqual([ids.famA]);
    expect((await rowOf(id))?.rawAssetId).not.toBeNull();
  });

  it("paperDrawingUploadOpen: open only for someone who may draw and upload here, and only while the book's family has it on", async () => {
    expect(await paperDrawingUploadOpen(as(actors.childA), ids.childPage, open)).toBe(true);
    expect(await paperDrawingUploadOpen(as(actors.childA), ids.childPage, async () => false)).toBe(false);
    const asked: string[] = [];
    await paperDrawingUploadOpen(as(actors.parentA), ids.childPage, async (f) => {
      asked.push(f);
      return true;
    });
    expect(asked).toEqual([ids.famA]);
    await expectDenied(() => paperDrawingUploadOpen(as(actors.parentC), ids.childPage, open), "outside_family");
    await expectDenied(() => paperDrawingUploadOpen(as(actors.siblingA), ids.childPage, open));
    await expectDenied(() => paperDrawingUploadOpen(as(actors.parentN), pageN, open), "consent_required");
  });
});

describe("processing failures and races (Codex, PR #88)", () => {
  it("deletes the pictures already written when a later write fails", async () => {
    const id = await uploaded(actors.childA);
    const written: string[] = [];
    let puts = 0;
    const flaky: MediaBucket = {
      get: (k, o) => bucket.get(k, o),
      delete: (k) => bucket.delete(k),
      put: async (k, v, o) => {
        puts += 1;
        if (puts === 2) throw new Error("R2 write failed");
        written.push(k);
        return bucket.put(k, v, o);
      },
    };
    await expect(processPaperDrawing(as(actors.childA), { ...media(), bucket: flaky }, fixed(fakeProcessor().processor), id)).rejects.toThrow("R2 write failed");
    expect(written).toHaveLength(1);
    expect(await bucket.get(written[0]!)).toBeNull();
    expect(await db.select().from(asset).where(eq(asset.kind, "drawing"))).toEqual([]);
  });

  it("a deletion still takes the pictures processing stored after the deletion read the row", async () => {
    const id = await uploaded(actors.childA);
    // Processing commits between deletePaperDrawing's read and its batch.
    const keys = [`media/${crypto.randomUUID()}`, `media/${crypto.randomUUID()}`];
    let committed = false;
    const racingDb = new Proxy(db, {
      get(target, prop, receiver) {
        if (prop === "batch") {
          return async (statements: Parameters<Database["batch"]>[0]) => {
            if (!committed) {
              committed = true;
              for (const [i, key] of keys.entries()) {
                await bucket.put(key, new Uint8Array([i]).buffer, { httpMetadata: { contentType: "image/png" }, onlyIf: { etagDoesNotMatch: "*" } });
                await db.insert(asset).values({ id: `asset-race-${i}`, familyId: ids.famA, bookId: ids.bookA, kind: "drawing", status: "ready", r2Key: key, contentType: "image/png", moderationStatus: "held" });
              }
              await db.update(paperDrawing).set({ originalAssetId: "asset-race-0", cleanedAssetId: "asset-race-1" }).where(eq(paperDrawing.id, id));
            }
            return target.batch(statements);
          };
        }
        const value: unknown = Reflect.get(target, prop, receiver);
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
    await deletePaperDrawing({ db: racingDb, actor: actors.childA }, bucket, id);
    expect(await rowOf(id)).toBeUndefined();
    expect(await db.select().from(asset)).toEqual([]);
    for (const key of keys) expect(await bucket.get(key)).toBeNull();
  });
});

describe("listPaperDrawings (book.read)", () => {
  it("gives a URL only once image moderation passed the picture", async () => {
    const id = await uploaded(actors.childA);
    const { processor } = fakeProcessor();
    await processPaperDrawing(as(actors.childA), media(), fixed(processor), id);
    const row = await rowOf(id);

    let [view] = await listPaperDrawings(as(actors.parentA), media(), ids.bookA);
    expect(view).toMatchObject({ original: { url: null, hidden: true }, cleaned: { url: null, hidden: true }, canRemove: true });

    await db.update(asset).set({ moderationStatus: "passed" }).where(eq(asset.id, row!.cleanedAssetId!));
    [view] = await listPaperDrawings(as(actors.childA), media(), ids.bookA);
    expect(view?.original).toEqual({ url: null, hidden: true });
    expect(view?.cleaned?.hidden).toBe(false);
    const served = await readSignedMedia(db, media(), tokenOf(view!.cleaned!.url!));
    expect(served.ok).toBe(true);

    // A blocked picture is hidden again.
    await db.update(asset).set({ moderationStatus: "blocked" }).where(eq(asset.id, row!.cleanedAssetId!));
    [view] = await listPaperDrawings(as(actors.childA), media(), ids.bookA);
    expect(view?.cleaned).toEqual({ url: null, hidden: true });
  });

  it("lets only the parent and the uploader remove one", async () => {
    const id = await uploaded(actors.childA);
    await processPaperDrawing(as(actors.childA), media(), fixed(fakeProcessor().processor), id);
    expect((await listPaperDrawings(as(actors.siblingA), media(), ids.bookA)).map((v) => v.canRemove)).toEqual([false]);
    expect((await listPaperDrawings(as(actors.coAuthorB), media(), ids.bookA)).map((v) => v.canRemove)).toEqual([false]);
  });

  it("refuses another family and a missing book", async () => {
    await expectDenied(() => listPaperDrawings(as(actors.parentC), media(), ids.bookA), "outside_family");
    await expectDenied(() => listPaperDrawings(as(actors.childB), media(), ids.bookA));
    await expectDenied(() => listPaperDrawings(as(actors.parentA), media(), "book-missing"));
  });
});

describe("a paper drawing's files never become a page's picture directly", () => {
  it("setPageDrawing refuses them, even once passed", async () => {
    const id = await uploaded(actors.childA);
    await processPaperDrawing(as(actors.childA), media(), fixed(fakeProcessor().processor), id);
    const row = await rowOf(id);
    await db.update(asset).set({ moderationStatus: "passed" });
    for (const assetId of [row!.originalAssetId!, row!.cleanedAssetId!]) {
      await expect(setPageDrawing(as(actors.childA), bucket, ids.childPage, assetId)).rejects.toBeInstanceOf(InvalidInputError);
    }
  });
});

describe("deletePaperDrawing (asset.delete on the original)", () => {
  async function processed(actor: Actor = actors.childA): Promise<string> {
    const id = await uploaded(actor);
    await processPaperDrawing(as(actor), media(), fixed(fakeProcessor().processor), id);
    return id;
  }

  it("lets the uploader delete it: both files and their R2 objects go, and the row", async () => {
    const id = await processed();
    const row = await rowOf(id);
    const keys = [(await assetOf(row!.originalAssetId))!.r2Key, (await assetOf(row!.cleanedAssetId))!.r2Key];
    await deletePaperDrawing(as(actors.childA), bucket, id);
    expect(await rowOf(id)).toBeUndefined();
    expect(await db.select().from(asset)).toEqual([]);
    for (const key of keys) expect(await bucket.get(key)).toBeNull();
  });

  it("lets the family's parent delete any, and an unprocessed one too", async () => {
    await deletePaperDrawing(as(actors.parentA), bucket, await processed());
    const pending = await uploaded(actors.childA);
    await deletePaperDrawing(as(actors.parentA), bucket, pending);
    expect(await db.select().from(paperDrawing)).toEqual([]);
    expect(await db.select().from(asset)).toEqual([]);
  });

  it("refuses a sibling, a co-author, another family and a missing one", async () => {
    const id = await processed();
    await expectDenied(() => deletePaperDrawing(as(actors.siblingA), bucket, id));
    await expectDenied(() => deletePaperDrawing(as(actors.coAuthorB), bucket, id));
    await expectDenied(() => deletePaperDrawing(as(actors.parentC), bucket, id), "outside_family");
    await expectDenied(() => deletePaperDrawing(as(actors.parentA), bucket, "paper-missing"));
    expect(await rowOf(id)).toBeDefined();
  });

  it("keeps a drawing with an open moderation flag until a reviewer decides, so the flag isn't deleted with it (code-review, PR #88)", async () => {
    const id = await processed();
    const row = await rowOf(id);
    await db.update(asset).set({ moderationStatus: "blocked" }).where(eq(asset.id, row!.cleanedAssetId!));
    await db.insert(moderationFlag).values({ id: "flag-paper", familyId: ids.famA, bookId: ids.bookA, assetId: row!.cleanedAssetId!, source: "image_moderation", category: "other", status: "open" });
    await expect(deletePaperDrawing(as(actors.parentA), bucket, id)).rejects.toBeInstanceOf(InvalidInputError);
    expect(await rowOf(id)).toBeDefined();
    expect(await db.select().from(asset)).toHaveLength(2);
    expect(await db.select().from(moderationFlag).where(eq(moderationFlag.id, "flag-paper"))).toHaveLength(1);
    // Once a reviewer has decided, it can go.
    await db.update(moderationFlag).set({ status: "resolved", resolvedAt: new Date() }).where(eq(moderationFlag.id, "flag-paper"));
    await deletePaperDrawing(as(actors.parentA), bucket, id);
    expect(await rowOf(id)).toBeUndefined();
  });

  it("is refused on legal hold, and nothing is deleted", async () => {
    const id = await processed();
    await db.update(family).set({ legalHold: true }).where(eq(family.id, ids.famA));
    await expect(deletePaperDrawing(as(actors.parentA), bucket, id)).rejects.toBeInstanceOf(DeletionOnHoldError);
    expect(await rowOf(id)).toBeDefined();
    expect(await db.select().from(asset)).toHaveLength(2);
  });
});

describe("retention", () => {
  it("deleting the child deletes their paper drawings, files and R2 objects, a grown-up's upload filed under them included", async () => {
    const kid = "child-paper";
    await db.insert(childProfile).values({ id: kid, familyId: ids.famA, nickname: "Kid P", ageBand: "5-8", avatar: "avatar-fox", pinHash: "hash:synthetic", aiLevel: "light" });
    await db.insert(page).values({ id: "page-paper", bookId: ids.bookA2, position: 5 });
    // The grown-up's upload, filed under the child.
    await db.insert(paperDrawing).values({ id: "paper-filed", familyId: ids.famA, bookId: ids.bookA2, childProfileId: kid });
    await db.insert(asset).values({ id: "asset-filed", familyId: ids.famA, bookId: ids.bookA2, kind: "drawing", status: "ready", r2Key: `media/${crypto.randomUUID()}`, contentType: "image/png", createdByParentUserId: ids.parentA, moderationStatus: "held" });
    await db.update(paperDrawing).set({ originalAssetId: "asset-filed" }).where(eq(paperDrawing.id, "paper-filed"));
    // Another drawing of the family, not the child's, stays.
    const other = await uploaded(actors.childA);
    await processPaperDrawing(as(actors.childA), media(), fixed(fakeProcessor().processor), other);

    await deleteChildProfile(as(parent(ids.parentA, ids.famA, true)), { bucket }, kid);
    expect(await rowOf("paper-filed")).toBeUndefined();
    expect(await assetOf("asset-filed")).toBeUndefined();
    expect(await rowOf(other)).toBeDefined();
    await db.delete(page).where(eq(page.id, "page-paper"));
  });

  it("a grown-up's upload filed under the child goes in that child's download, unless moderation blocked it (Codex, PR #88)", async () => {
    await db.update(page).set({ illustratorContributorId: "contrib-child-a-illustrator" }).where(eq(page.id, ids.childPage));
    const id = await uploaded(actors.parentA);
    const { storedAssetIds } = await processPaperDrawing(as(actors.parentA), media(), fixed(fakeProcessor().processor), id);
    const grownUp = parent(ids.parentA, ids.famA, true);
    expect((await createChildDataArchive(as(grownUp), media(), ids.famA)).files).toBe(2);
    await db.update(asset).set({ moderationStatus: "blocked" }).where(eq(asset.id, storedAssetIds[1]!));
    expect((await createChildDataArchive(as(grownUp), media(), ids.famA)).files).toBe(1);
  });

  it("the nightly raw-upload rule deletes an upload never processed, with its row, and skips a family on legal hold", async () => {
    const id = await uploaded(actors.childA);
    const rawKey = (await assetOf((await rowOf(id))?.rawAssetId))!.r2Key;
    now += 25 * hour;
    await db.update(family).set({ legalHold: true }).where(eq(family.id, ids.famA));
    expect(await purgeRawUploads(as(retentionJob), bucket, now)).toMatchObject({ deleted: 0, held: 1 });
    expect(await rowOf(id)).toBeDefined();

    await db.update(family).set({ legalHold: false }).where(eq(family.id, ids.famA));
    expect(await purgeRawUploads(as(retentionJob), bucket, now)).toMatchObject({ deleted: 1 });
    expect(await rowOf(id)).toBeUndefined();
    expect(await bucket.get(rawKey)).toBeNull();
  });

  it("the raw upload stays while the family is on legal hold when processing finishes, for the nightly rule to delete later", async () => {
    const id = await uploaded(actors.childA);
    const rawId = (await rowOf(id))!.rawAssetId!;
    await db.update(family).set({ legalHold: true }).where(eq(family.id, ids.famA));
    await processPaperDrawing(as(actors.childA), media(), fixed(fakeProcessor().processor), id);
    expect(await assetOf(rawId)).toMatchObject({ kind: "upload" });
    expect((await rowOf(id))?.rawAssetId).toBeNull();
    await db.update(family).set({ legalHold: false }).where(eq(family.id, ids.famA));
    now += 25 * hour;
    await purgeRawUploads(as(retentionJob), bucket, now);
    expect(await assetOf(rawId)).toBeUndefined();
    // The processed drawing stays.
    expect(await db.select().from(asset).where(inArray(asset.kind, ["drawing"]))).toHaveLength(2);
  });
});
