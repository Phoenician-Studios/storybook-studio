import type { Actor } from "@storybook-studio/policy";
import { desc, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  AccessDeniedError,
  createAssetUpload,
  InvalidInputError,
  issueAssetDownloadUrl,
  MediaNotConfiguredError,
  readSignedMedia,
  signedUrlTtlMs,
  writeSignedMedia,
  type AccessContext,
  type Database,
  type MediaBucket,
  type MediaContext,
  type NewUpload,
} from "../../src/access";
import { asset, auditLog, book, family, mediaDeletion, parentUser } from "../../src/schema";
import { localD1 } from "./d1";
import { actors, grant, ids, parent, revoke, seed } from "./seed";

// Authorization tests for the media functions (SS-32), against a local D1 and
// a local R2: signed URLs are issued only after authorize() allows the read or
// upload, they expire in minutes, they name one object and one operation, and
// object keys carry no personal information. Synthetic data only.

let db: Database;
let bucket: MediaBucket;
let dispose: () => Promise<void>;

/** A synthetic signing secret, made fresh for this run. */
function randomSecret(): string {
  return btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32))));
}

const secret = randomSecret();
let now = Date.UTC(2026, 0, 1);
const media = (): MediaContext => ({ bucket, signingSecret: secret, now: () => now });

const as = (actor: Actor): AccessContext => ({ db, actor });

const famD = "fam-d";
const parentD = "parent-d";
const bookD = "book-d";
const bookN = "book-n";
const actorD = parent(parentD, famD);

const png: NewUpload = { kind: "drawing", contentType: "image/png", byteSize: 8 };
const pngBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

beforeAll(async () => {
  ({ db, bucket, dispose } = await localD1());
  await seed(db);
  // A family used to revoke consent mid-test, and a book in the family that never gave consent.
  await db.insert(family).values({ id: famD });
  await db.insert(parentUser).values({ id: parentD, familyId: famD, name: "Parent D", email: "parent-d@example.test" });
  await grant(db, famD, ["vpc"], parentD);
  await db.insert(book).values([
    { id: bookD, familyId: famD, title: "Synthetic Book D", mode: "parent" },
    { id: bookN, familyId: ids.famNoConsent, title: "Synthetic Book N", mode: "parent" },
  ]);
}, 60_000);

afterAll(async () => {
  await dispose();
});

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

async function auditCount(): Promise<number> {
  return (await db.select({ id: auditLog.id }).from(auditLog)).length;
}

async function expectDenied(run: () => Promise<unknown>, reason: string, actorId: string) {
  const before = await auditCount();
  const error = await run().then(
    () => null,
    (e: unknown) => e,
  );
  expect(error).toBeInstanceOf(AccessDeniedError);
  expect((error as AccessDeniedError).reason).toBe(reason);
  expect(await auditCount()).toBe(before + 1);
  const [row] = await db.select().from(auditLog).orderBy(desc(auditLog.occurredAt), desc(auditLog.id)).limit(1);
  expect(row).toMatchObject({ action: "authz.denied", actorId });
}

/** Upload synthetic bytes as parent A and return the ready asset's ID. */
async function readyAsset(input: NewUpload = png, bytes = pngBytes): Promise<string> {
  const ticket = await createAssetUpload(as(actors.parentA), media(), ids.bookA, input);
  const stored = await writeSignedMedia(db, media(), tokenOf(ticket.url), {
    contentType: input.contentType,
    contentLength: bytes.byteLength,
    body: bodyOf(bytes),
  });
  expect(stored).toEqual({ ok: true, assetId: ticket.assetId });
  return ticket.assetId;
}

describe("createAssetUpload", () => {
  it("lets a parent register an upload and returns a URL that expires in minutes", async () => {
    const ticket = await createAssetUpload(as(actors.parentA), media(), ids.bookA, png);
    expect(ticket.expiresAt.getTime()).toBe(now + signedUrlTtlMs);
    expect(signedUrlTtlMs).toBeLessThanOrEqual(10 * 60 * 1000);
    const [row] = await db.select().from(asset).where(eq(asset.id, ticket.assetId));
    expect(row).toMatchObject({ familyId: ids.famA, bookId: ids.bookA, status: "pending", createdByParentUserId: ids.parentA });
  });

  it("uses object keys with no personal information or family IDs", async () => {
    const drawing = await createAssetUpload(as(actors.parentA), media(), ids.bookA, png);
    const raw = await createAssetUpload(as(actors.childA), media(), ids.bookA, { kind: "upload", contentType: "image/jpeg", byteSize: 100 });
    const rows = await db.select().from(asset).where(eq(asset.bookId, ids.bookA));
    const keyOf = (id: string) => rows.find((r) => r.id === id)?.r2Key ?? "";
    const uuid = "[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}";
    expect(keyOf(drawing.assetId)).toMatch(new RegExp(`^media/${uuid}$`));
    expect(keyOf(raw.assetId)).toMatch(new RegExp(`^raw/${uuid}$`));
    for (const key of [keyOf(drawing.assetId), keyOf(raw.assetId)]) {
      for (const id of [ids.famA, ids.bookA, ids.parentA, ids.childA, "Kid A", "parent-a@example.test"]) {
        expect(key).not.toContain(id);
      }
      // The key isn't the asset ID either, so a URL can't be guessed from a row ID.
      expect(key).not.toContain(drawing.assetId);
    }
    // Raw uploads carry a deletion deadline; the R2 lifecycle rule on raw/ is the backstop.
    expect(rows.find((r) => r.id === raw.assetId)?.deleteAfter?.getTime()).toBe(now + 24 * 60 * 60 * 1000);
    expect(rows.find((r) => r.id === drawing.assetId)?.deleteAfter).toBeNull();
  });

  it("lets a contributing child and an invited co-author upload", async () => {
    const child = await createAssetUpload(as(actors.childA), media(), ids.bookA, png);
    const coAuthor = await createAssetUpload(as(actors.coAuthorB), media(), ids.bookA, png);
    const rows = await db.select().from(asset).where(eq(asset.bookId, ids.bookA));
    expect(rows.find((r) => r.id === child.assetId)?.createdByChildProfileId).toBe(ids.childA);
    expect(rows.find((r) => r.id === coAuthor.assetId)?.createdByParentUserId).toBe(ids.parentB);
  });

  it("denies a child who isn't a contributor to the book", async () => {
    await expectDenied(() => createAssetUpload(as(actors.siblingA), media(), ids.bookA, png), "not_a_contributor", ids.siblingA);
  });

  it("denies another family's parent and child (cross-family)", async () => {
    await expectDenied(() => createAssetUpload(as(actors.parentC), media(), ids.bookA, png), "outside_family", ids.parentC);
    await expectDenied(() => createAssetUpload(as(actors.childB), media(), ids.bookA, png), "outside_family", ids.childB);
  });

  it("denies any upload before verifiable parental consent", async () => {
    await expectDenied(() => createAssetUpload(as(actors.parentN), media(), bookN, png), "consent_required", ids.parentN);
    expect(await db.select().from(asset).where(eq(asset.bookId, bookN))).toHaveLength(0);
  });

  it("treats a missing book like a denial", async () => {
    await expectDenied(() => createAssetUpload(as(actors.parentA), media(), "no-such-book", png), "not_found", ids.parentA);
  });

  it("refuses kinds, types and sizes it doesn't accept from the browser", async () => {
    const bad: NewUpload[] = [
      { kind: "narration" as "drawing", contentType: "image/png", byteSize: 8 },
      { kind: "drawing", contentType: "image/svg+xml", byteSize: 8 },
      { kind: "drawing", contentType: "image/png", byteSize: 0 },
      { kind: "drawing", contentType: "image/png", byteSize: 16 * 1024 * 1024 },
    ];
    for (const input of bad) {
      await expect(createAssetUpload(as(actors.parentA), media(), ids.bookA, input)).rejects.toBeInstanceOf(InvalidInputError);
    }
  });

  it("fails closed, writing nothing, when the signing secret is missing or weak", async () => {
    const before = (await db.select().from(asset)).length;
    for (const signingSecret of [undefined, "", btoa("too-short")]) {
      await expect(createAssetUpload(as(actors.parentA), { bucket, signingSecret }, ids.bookA, png)).rejects.toBeInstanceOf(
        MediaNotConfiguredError,
      );
    }
    expect((await db.select().from(asset)).length).toBe(before);
  });
});

describe("issueAssetDownloadUrl", () => {
  let assetId: string;
  beforeAll(async () => {
    assetId = await readyAsset();
  });

  it("lets the family's parent, a contributing child and a co-author read", async () => {
    for (const actor of [actors.parentA, actors.childA, actors.siblingA, actors.coAuthorB]) {
      const signed = await issueAssetDownloadUrl(as(actor), media(), assetId);
      expect(signed.expiresAt.getTime()).toBe(now + signedUrlTtlMs);
      const served = await readSignedMedia(db, media(), tokenOf(signed.url));
      expect(served.ok).toBe(true);
    }
  });

  it("serves the exact bytes and type that were uploaded", async () => {
    const signed = await issueAssetDownloadUrl(as(actors.parentA), media(), assetId);
    const served = await readSignedMedia(db, media(), tokenOf(signed.url));
    if (!served.ok) throw new Error(served.reason);
    expect(served.contentType).toBe("image/png");
    expect(new Uint8Array(await new Response(served.body).arrayBuffer())).toEqual(pngBytes);
  });

  it("denies another family's parent and child (cross-family)", async () => {
    await expectDenied(() => issueAssetDownloadUrl(as(actors.parentC), media(), assetId), "outside_family", ids.parentC);
    await expectDenied(() => issueAssetDownloadUrl(as(actors.childB), media(), assetId), "outside_family", ids.childB);
  });

  it("treats a missing asset like a denial", async () => {
    await expectDenied(() => issueAssetDownloadUrl(as(actors.parentA), media(), crypto.randomUUID()), "not_found", ids.parentA);
  });

  it("issues no URL for an asset whose bytes haven't arrived", async () => {
    const pending = await createAssetUpload(as(actors.parentA), media(), ids.bookA, png);
    await expect(issueAssetDownloadUrl(as(actors.parentA), media(), pending.assetId)).rejects.toBeInstanceOf(InvalidInputError);
  });
});

describe("readSignedMedia and writeSignedMedia", () => {
  it("refuses an expired URL", async () => {
    const assetId = await readyAsset();
    const signed = await issueAssetDownloadUrl(as(actors.parentA), media(), assetId);
    const issuedAt = now;
    now = issuedAt + signedUrlTtlMs;
    expect(await readSignedMedia(db, media(), tokenOf(signed.url))).toMatchObject({ ok: false, status: 404, reason: "expired" });
    now = issuedAt;
  });

  it("refuses a tampered token, and one signed with another key", async () => {
    const a = await issueAssetDownloadUrl(as(actors.parentA), media(), await readyAsset());
    const b = await issueAssetDownloadUrl(as(actors.parentA), media(), await readyAsset());
    const [version, , sigA] = tokenOf(a.url).split(".");
    const [, bodyB] = tokenOf(b.url).split(".");
    expect(await readSignedMedia(db, media(), `${version}.${bodyB}.${sigA}`)).toMatchObject({ ok: false, reason: "bad_signature" });

    const otherKey: MediaContext = { bucket, signingSecret: randomSecret(), now: () => now };
    expect(await readSignedMedia(db, otherKey, tokenOf(a.url))).toMatchObject({ ok: false, reason: "bad_signature" });
    for (const junk of ["", "v1", "v1.x.y", "v2.a.b", "../../raw/x"]) {
      expect(await readSignedMedia(db, media(), junk)).toMatchObject({ ok: false, status: 404 });
    }
  });

  it("keeps download and upload URLs apart", async () => {
    const upload = await createAssetUpload(as(actors.parentA), media(), ids.bookA, png);
    expect(await readSignedMedia(db, media(), tokenOf(upload.url))).toMatchObject({ ok: false, reason: "wrong_operation" });

    const download = await issueAssetDownloadUrl(as(actors.parentA), media(), await readyAsset());
    const write = await writeSignedMedia(db, media(), tokenOf(download.url), { contentType: "image/png", contentLength: 8, body: bodyOf(pngBytes) });
    expect(write).toMatchObject({ ok: false, reason: "wrong_operation" });
  });

  it("accepts an upload URL once", async () => {
    const ticket = await createAssetUpload(as(actors.parentA), media(), ids.bookA, png);
    const upload = { contentType: "image/png", contentLength: 8, body: bodyOf(pngBytes) };
    expect((await writeSignedMedia(db, media(), tokenOf(ticket.url), upload)).ok).toBe(true);
    const again = await writeSignedMedia(db, media(), tokenOf(ticket.url), { ...upload, body: bodyOf(pngBytes) });
    expect(again).toMatchObject({ ok: false, reason: "asset_not_pending" });
  });

  it("lets only one of two concurrent uploads on the same URL win", async () => {
    const ticket = await createAssetUpload(as(actors.parentA), media(), ids.bookA, png);
    const first = new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]);
    const second = new Uint8Array([8, 7, 6, 5, 4, 3, 2, 1]);
    const results = await Promise.all(
      [first, second].map((bytes) =>
        writeSignedMedia(db, media(), tokenOf(ticket.url), { contentType: "image/png", contentLength: 8, body: bodyOf(bytes) }),
      ),
    );
    expect(results.filter((r) => r.ok)).toHaveLength(1);
    expect(results.filter((r) => !r.ok)).toEqual([expect.objectContaining({ status: 404 })]);

    const [row] = await db.select().from(asset).where(eq(asset.id, ticket.assetId));
    expect(row).toMatchObject({ status: "ready", byteSize: 8 });
    const object = await bucket.get(row?.r2Key ?? "");
    const storedBytes = new Uint8Array(await new Response(object?.body).arrayBuffer());
    // The stored object is the winner's, and it isn't overwritten afterwards.
    const winner = results[0]?.ok ? first : second;
    expect(storedBytes).toEqual(winner);
  });

  it("an upload still in flight when its asset is deleted leaves no object behind (SS-66)", async () => {
    const ticket = await createAssetUpload(as(actors.parentA), media(), ids.bookA, png);
    const [row] = await db.select().from(asset).where(eq(asset.id, ticket.assetId));
    const key = row?.r2Key ?? "";
    // The parent deletes the asset (as a child deletion does) while the bytes are still arriving.
    const body = new ReadableStream<Uint8Array>({
      async pull(controller) {
        await db.delete(asset).where(eq(asset.id, ticket.assetId));
        controller.enqueue(pngBytes);
        controller.close();
      },
      // Lazy: pulled only once the upload reads it, after its pending check.
    }, { highWaterMark: 0 });
    const write = await writeSignedMedia(db, media(), tokenOf(ticket.url), { contentType: "image/png", contentLength: 8, body });
    expect(write).toMatchObject({ ok: false, status: 404, reason: "asset_not_pending" });
    expect(await bucket.get(key)).toBeNull();
    expect(await db.select().from(mediaDeletion).where(eq(mediaDeletion.r2Key, key))).toHaveLength(0);
  });

  it("if R2 fails then, the object stays queued for the nightly purge", async () => {
    const ticket = await createAssetUpload(as(actors.parentA), media(), ids.bookA, png);
    const [row] = await db.select().from(asset).where(eq(asset.id, ticket.assetId));
    const key = row?.r2Key ?? "";
    const body = new ReadableStream<Uint8Array>({
      async pull(controller) {
        await db.delete(asset).where(eq(asset.id, ticket.assetId));
        controller.enqueue(pngBytes);
        controller.close();
      },
      // Lazy: pulled only once the upload reads it, after its pending check.
    }, { highWaterMark: 0 });
    const failingDelete: MediaContext = { ...media(), bucket: { get: (k) => bucket.get(k), put: (...a) => bucket.put(...a), delete: () => Promise.reject(new Error("synthetic")) } };
    await writeSignedMedia(db, failingDelete, tokenOf(ticket.url), { contentType: "image/png", contentLength: 8, body });
    expect(await db.select().from(mediaDeletion).where(eq(mediaDeletion.r2Key, key))).toHaveLength(1);
    expect(await bucket.get(key)).not.toBeNull();
    await bucket.delete(key);
    await db.delete(mediaDeletion).where(eq(mediaDeletion.r2Key, key));
  });

  it("refuses an upload whose object already exists, leaving it untouched", async () => {
    const ticket = await createAssetUpload(as(actors.parentA), media(), ids.bookA, png);
    const [row] = await db.select().from(asset).where(eq(asset.id, ticket.assetId));
    const key = row?.r2Key ?? "";
    await bucket.put(key, new Uint8Array([9]).buffer, { httpMetadata: { contentType: "image/png" }, onlyIf: { etagDoesNotMatch: "*" } });
    const write = await writeSignedMedia(db, media(), tokenOf(ticket.url), { contentType: "image/png", contentLength: 8, body: bodyOf(pngBytes) });
    expect(write).toMatchObject({ ok: false, status: 404, reason: "already_uploaded" });
    const object = await bucket.get(key);
    expect(new Uint8Array(await new Response(object?.body).arrayBuffer())).toEqual(new Uint8Array([9]));
  });

  it("enforces the declared content type and size", async () => {
    const ticket = await createAssetUpload(as(actors.parentA), media(), ids.bookA, png);
    const token = tokenOf(ticket.url);
    expect(await writeSignedMedia(db, media(), token, { contentType: "image/svg+xml", contentLength: 8, body: bodyOf(pngBytes) })).toMatchObject({
      ok: false,
      status: 415,
    });
    expect(await writeSignedMedia(db, media(), token, { contentType: "image/png", contentLength: 9, body: bodyOf(pngBytes) })).toMatchObject({
      ok: false,
      status: 413,
    });
    // A body longer than declared is cut off even without a Content-Length header.
    const tooLong = new Uint8Array(9);
    expect(await writeSignedMedia(db, media(), token, { contentType: "image/png", contentLength: null, body: bodyOf(tooLong) })).toMatchObject({
      ok: false,
      status: 413,
    });
    const [row] = await db.select().from(asset).where(eq(asset.id, ticket.assetId));
    expect(row?.status).toBe("pending");
  });

  it("re-checks consent when the bytes arrive", async () => {
    const ticket = await createAssetUpload(as(actorD), media(), bookD, png);
    await revoke(db, famD, "vpc", parentD);
    const write = await writeSignedMedia(db, media(), tokenOf(ticket.url), { contentType: "image/png", contentLength: 8, body: bodyOf(pngBytes) });
    expect(write).toMatchObject({ ok: false, status: 404, reason: "consent_required" });
    const [row] = await db.select().from(asset).where(eq(asset.id, ticket.assetId));
    expect(row?.status).toBe("pending");
    expect(await bucket.get(row?.r2Key ?? "")).toBeNull();
  });

  it("stops serving an asset as soon as its row is deleted", async () => {
    const assetId = await readyAsset();
    const signed = await issueAssetDownloadUrl(as(actors.parentA), media(), assetId);
    await db.delete(asset).where(eq(asset.id, assetId));
    expect(await readSignedMedia(db, media(), tokenOf(signed.url))).toMatchObject({ ok: false, reason: "asset_gone" });
  });

  it("serves nothing when the signing secret is missing", async () => {
    const signed = await issueAssetDownloadUrl(as(actors.parentA), media(), await readyAsset());
    await expect(readSignedMedia(db, { bucket, signingSecret: undefined }, tokenOf(signed.url))).rejects.toBeInstanceOf(MediaNotConfiguredError);
  });
});
