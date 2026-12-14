import type { Actor, SystemActor } from "@storybook-studio/policy";
import { crc32 as nodeCrc32 } from "node:zlib";
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  AccessDeniedError,
  ArchiveInterruptedError,
  ArchiveRateLimitedError,
  ArchiveTooLargeError,
  createChildDataArchive,
  dataExportPathPrefix,
  deleteChildProfile,
  maxArchiveBytes,
  maxArchivesPerDay,
  purgeDataExports,
  readDataExport,
  type AccessContext,
  type ChildDataArchiveIndex,
  type Database,
  type MediaBucket,
  type MediaContext,
} from "../../src/access";
import { aiVersion, asset, auditLog, book, childProfile, contributor, dataExport, family, mediaDeletion, page, parentUser } from "../../src/schema";
import { localD1 } from "./d1";
import { actors, grant, parent, seed } from "./seed";

// Authorization and behaviour tests for the download ZIP (SS-166) against a
// local D1 and a local R2: making it (grown-up PIN, own family only), what
// goes in it, the signed one-download URL (cross-family denied even with the
// token), deletion after the download, with a child's deletion, and by the
// nightly retention rule after 24 hours. Synthetic data and bytes only.

let db: Database;
let bucket: MediaBucket;
let dispose: () => Promise<void>;

function randomSecret(): string {
  return btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32))));
}
const secret = randomSecret();
let now = Date.now();
const media = (): MediaContext => ({ bucket, signingSecret: secret, now: () => now });

const as = (actor: Actor): AccessContext => ({ db, actor });
const withPin = (actor: Actor): Actor => (actor.kind === "parent" ? { ...actor, grownUpPinVerified: true } : actor);
const retentionJob: SystemActor = { kind: "system", job: "retention" };
const backupJob: SystemActor = { kind: "system", job: "backup" };

// Family X: two children. Kid X1 drew two pictures on their own pages and
// recorded narration; Kid X2 has a drawing a grown-up uploaded onto Kid X2's
// page. Not in the ZIP: the parent's own drawing on the parent's page, a raw
// upload, a cover picture and an unfinished upload.
const famX = "fam-x";
const parentX = parent("parent-x", famX);
const kidX1 = "kid-x1";
const kidX2 = "kid-x2";
const bookX = "book-x";
const key = (n: number) => `media/00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const bytesOf = (n: number, length: number) => Uint8Array.from({ length }, (_, i) => (n * 31 + i) & 0xff);
const objects = {
  kid1Drawing1: { key: key(1), bytes: bytesOf(1, 1000), type: "image/png" },
  kid1Drawing2: { key: key(2), bytes: bytesOf(2, 70_000), type: "image/jpeg" },
  kid1Narration: { key: key(3), bytes: bytesOf(3, 5000), type: "audio/webm" },
  kid2Drawing: { key: key(4), bytes: bytesOf(4, 300), type: "image/webp" },
  parentDrawing: { key: key(5), bytes: bytesOf(5, 10), type: "image/png" },
  rawUpload: { key: key(6), bytes: bytesOf(6, 10), type: "image/png" },
  cover: { key: key(7), bytes: bytesOf(7, 10), type: "image/png" },
  aiVersion: { key: key(9), bytes: bytesOf(9, 20), type: "image/png" },
};

async function putObject(r2Key: string, bytes: Uint8Array, contentType: string) {
  await bucket.put(r2Key, bytes.slice().buffer, { httpMetadata: { contentType }, onlyIf: { etagDoesNotMatch: "*" } });
}

async function seedFamilyX() {
  await db.insert(family).values({ id: famX });
  await db.insert(parentUser).values({ id: parentX.parentUserId, familyId: famX, name: "Parent X", email: "parent-x@example.test" });
  await grant(db, famX, ["vpc"], parentX.parentUserId);
  await db.insert(childProfile).values([
    { id: kidX1, familyId: famX, nickname: "Kid X/One..", ageBand: "5-8", avatar: "avatar-fox", pinHash: "hash:synthetic" },
    { id: kidX2, familyId: famX, nickname: "Kid X Two", ageBand: "9-12", avatar: "avatar-owl", pinHash: "hash:synthetic" },
  ]);
  await db.insert(book).values({ id: bookX, familyId: famX, title: "Synthetic book X", mode: "co" });
  await db.insert(contributor).values([
    { id: "cx-1", bookId: bookX, childProfileId: kidX1, role: "writer" },
    { id: "cx-2", bookId: bookX, childProfileId: kidX2, role: "writer" },
    { id: "cx-p", bookId: bookX, parentUserId: parentX.parentUserId, role: "writer" },
  ]);
  const a = (id: string, o: { key: string; bytes: Uint8Array; type: string }, extra: Partial<typeof asset.$inferInsert>) => ({
    id,
    familyId: famX,
    bookId: bookX,
    kind: "drawing" as const,
    status: "ready" as const,
    r2Key: o.key,
    contentType: o.type,
    byteSize: o.bytes.byteLength,
    ...extra,
  });
  await db.insert(asset).values([
    a("ax-1", objects.kid1Drawing1, { createdByChildProfileId: kidX1, createdAt: new Date(Date.UTC(2026, 10, 1)) }),
    a("ax-2", objects.kid1Drawing2, { createdByChildProfileId: kidX1, createdAt: new Date(Date.UTC(2026, 10, 2)) }),
    a("ax-n", objects.kid1Narration, { kind: "narration", createdByChildProfileId: kidX1 }),
    a("ax-k2", objects.kid2Drawing, { createdByParentUserId: parentX.parentUserId }),
    a("ax-p", objects.parentDrawing, { createdByParentUserId: parentX.parentUserId }),
    a("ax-raw", objects.rawUpload, { kind: "upload", createdByChildProfileId: kidX1 }),
    a("ax-cover", objects.cover, { kind: "cover_image", createdByParentUserId: parentX.parentUserId }),
    { id: "ax-pending", familyId: famX, bookId: bookX, kind: "drawing" as const, status: "pending" as const, r2Key: key(8), contentType: "image/png", byteSize: 10, createdByChildProfileId: kidX1 },
  ]);
  // An AI version (SS-86) of Kid X1's first drawing: a ready `drawing` asset credited to the child. Never in the ZIP.
  await db.insert(asset).values(a("ax-ai", objects.aiVersion, { createdByChildProfileId: kidX1 }));
  await db.insert(page).values([
    { id: "px-0", bookId: bookX, position: 0, text: "Synthetic", writerContributorId: "cx-1", drawingAssetId: "ax-1" },
    { id: "px-1", bookId: bookX, position: 1, text: "Synthetic", writerContributorId: "cx-1", drawingAssetId: "ax-2", narrationAssetId: "ax-n" },
    { id: "px-2", bookId: bookX, position: 2, text: "Synthetic", writerContributorId: "cx-2", drawingAssetId: "ax-k2" },
    { id: "px-3", bookId: bookX, position: 3, text: "Synthetic", writerContributorId: "cx-p", drawingAssetId: "ax-p" },
  ]);
  await db.insert(aiVersion).values({
    id: "aiv-x1",
    familyId: famX,
    bookId: bookX,
    pageId: "px-0",
    slot: "drawing",
    assetId: "ax-ai",
    sourceAssetId: "ax-1",
    feature: "magic_polish",
    provider: "synthetic",
    model: "synthetic-model",
    generatedAt: new Date(),
    idleSince: new Date(),
  });
  for (const o of Object.values(objects)) await putObject(o.key, o.bytes, o.type);
}

/** A strict reader for the archive, checking every structure and CRC against an independent CRC-32 (node:zlib). */
function readZip(zip: Uint8Array): Map<string, Uint8Array> {
  const v = new DataView(zip.buffer, zip.byteOffset, zip.byteLength);
  const eocd = zip.byteLength - 22;
  expect(v.getUint32(eocd, true)).toBe(0x06054b50);
  const count = v.getUint16(eocd + 10, true);
  const cdSize = v.getUint32(eocd + 12, true);
  const cdOffset = v.getUint32(eocd + 16, true);
  expect(cdOffset + cdSize).toBe(eocd);
  const files = new Map<string, Uint8Array>();
  let p = cdOffset;
  let expectedLocal = 0;
  for (let i = 0; i < count; i++) {
    expect(v.getUint32(p, true)).toBe(0x02014b50);
    expect(v.getUint16(p + 10, true)).toBe(0); // stored
    const crc = v.getUint32(p + 16, true);
    const size = v.getUint32(p + 20, true);
    expect(v.getUint32(p + 24, true)).toBe(size);
    const nameLength = v.getUint16(p + 28, true);
    const local = v.getUint32(p + 42, true);
    const name = new TextDecoder().decode(zip.subarray(p + 46, p + 46 + nameLength));
    expect(local).toBe(expectedLocal);
    expect(v.getUint32(local, true)).toBe(0x04034b50);
    expect(v.getUint16(local + 26, true)).toBe(nameLength);
    const start = local + 30 + nameLength;
    const data = zip.subarray(start, start + size);
    expect(nodeCrc32(data)).toBe(crc);
    expect(v.getUint32(start + size, true)).toBe(0x08074b50);
    expect(v.getUint32(start + size + 4, true)).toBe(crc);
    files.set(name, data);
    expectedLocal = start + size + 16;
    p += 46 + nameLength;
  }
  expect(expectedLocal).toBe(cdOffset);
  return files;
}

const tokenOf = (url: string) => url.slice(dataExportPathPrefix.length);

async function storedZip(familyId: string) {
  const rows = await db.select().from(dataExport).where(eq(dataExport.familyId, familyId));
  expect(rows).toHaveLength(1);
  const row = rows[0]!;
  const object = await bucket.get(row.r2Key);
  expect(object).not.toBeNull();
  return { row, bytes: new Uint8Array(await new Response(object!.body).arrayBuffer()) };
}

async function clearExports() {
  for (const row of await db.select().from(dataExport)) await bucket.delete(row.r2Key);
  await db.delete(dataExport);
  await db.delete(auditLog).where(eq(auditLog.action, "child_data.archived"));
}

beforeAll(async () => {
  ({ db, bucket, dispose } = await localD1());
  await seed(db);
  await seedFamilyX();
});

afterAll(async () => {
  await dispose();
});

beforeEach(async () => {
  now = Date.now();
  await clearExports();
  await db.update(family).set({ legalHold: false }).where(eq(family.id, famX));
});

describe("createChildDataArchive (childData.export, grown-up PIN)", () => {
  it("allowed: the parent with the PIN gets a ZIP of the JSON and each child's own drawings and recordings", async () => {
    const result = await createChildDataArchive(as(withPin(parentX)), media(), famX);
    expect(result.url.startsWith(dataExportPathPrefix)).toBe(true);
    expect(result.files).toBe(4);
    expect(result.expiresAt.getTime() - now).toBe(5 * 60 * 1000);

    const { row, bytes } = await storedZip(famX);
    expect(row.r2Key).toMatch(/^export\/[0-9a-f-]{36}$/);
    expect(row.byteSize).toBe(bytes.byteLength);
    // 23 hours: the hourly clean-up after expiry deletes it within the posted 24 (SS-166 review).
    expect(row.expiresAt.getTime() - row.createdAt.getTime()).toBe(23 * 60 * 60 * 1000);

    const files = readZip(bytes);
    const names = [...files.keys()];
    const root = names[0]!.split("/")[0]!;
    expect(root).toMatch(/^storybook-studio-children-\d{4}-\d{2}-\d{2}$/);
    expect(names.map((n) => n.slice(root.length + 1))).toEqual([
      "README.txt",
      "children.json",
      // The nickname is cleaned up for the folder name; children are numbered.
      "1-Kid-X-One/drawings/drawing-001.png",
      "1-Kid-X-One/drawings/drawing-002.jpg",
      "1-Kid-X-One/recordings/recording-001.webm",
      "2-Kid-X-Two/drawings/drawing-001.webp",
    ]);
    expect(files.get(`${root}/1-Kid-X-One/drawings/drawing-001.png`)).toEqual(objects.kid1Drawing1.bytes);
    expect(files.get(`${root}/1-Kid-X-One/drawings/drawing-002.jpg`)).toEqual(objects.kid1Drawing2.bytes);
    expect(files.get(`${root}/1-Kid-X-One/recordings/recording-001.webm`)).toEqual(objects.kid1Narration.bytes);
    expect(files.get(`${root}/2-Kid-X-Two/drawings/drawing-001.webp`)).toEqual(objects.kid2Drawing.bytes);

    const index = JSON.parse(new TextDecoder().decode(files.get(`${root}/children.json`))) as ChildDataArchiveIndex;
    expect(index.format).toBe("storybook-studio-child-data");
    expect(index.children.map((c) => c.profile.id)).toEqual([kidX1, kidX2]);
    expect(JSON.stringify(index)).not.toContain("hash:synthetic");
    expect(index.archive.files).toEqual([
      { childProfileId: kidX1, fileId: "ax-1", kind: "drawing", bookId: bookX, pagePosition: 0, path: `${root}/1-Kid-X-One/drawings/drawing-001.png` },
      { childProfileId: kidX1, fileId: "ax-2", kind: "drawing", bookId: bookX, pagePosition: 1, path: `${root}/1-Kid-X-One/drawings/drawing-002.jpg` },
      { childProfileId: kidX1, fileId: "ax-n", kind: "narration", bookId: bookX, pagePosition: 1, path: `${root}/1-Kid-X-One/recordings/recording-001.webm` },
      { childProfileId: kidX2, fileId: "ax-k2", kind: "drawing", bookId: bookX, pagePosition: 2, path: `${root}/2-Kid-X-Two/drawings/drawing-001.webp` },
    ]);
    // No object key, no other family's or the parent's own file.
    expect(JSON.stringify(index)).not.toContain("media/");
    expect(JSON.stringify(index.archive)).not.toContain("ax-p");
    // AI versions stay out, however they are stored (SS-166 review).
    expect(JSON.stringify(index.archive)).not.toContain("ax-ai");
    expect([...files.values()].some((f) => f.byteLength === objects.aiVersion.bytes.byteLength)).toBe(false);

    const audits = await db.select({ action: auditLog.action, metadata: auditLog.metadata }).from(auditLog).where(eq(auditLog.familyId, famX));
    expect(audits.map((a) => a.action)).toEqual(expect.arrayContaining(["child_data.exported", "child_data.archived"]));
    expect(audits.find((a) => a.action === "child_data.archived")?.metadata).toEqual({ children: 2, files: 4, skipped: 0, bytes: bytes.byteLength });
  });

  it("allowed: a new ZIP replaces the family's earlier one, object included", async () => {
    await createChildDataArchive(as(withPin(parentX)), media(), famX);
    const first = await storedZip(famX);
    await createChildDataArchive(as(withPin(parentX)), media(), famX);
    const second = await storedZip(famX);
    expect(second.row.id).not.toBe(first.row.id);
    expect(await bucket.get(first.row.r2Key)).toBeNull();
  });

  it("denied: without the grown-up PIN, a child, staff or a job (nothing stored)", async () => {
    await expect(createChildDataArchive(as(parentX), media(), famX)).rejects.toMatchObject({ reason: "grown_up_pin_required" });
    await expect(createChildDataArchive(as({ kind: "child", childProfileId: kidX1, familyId: famX, parentUserId: parentX.parentUserId }), media(), famX)).rejects.toBeInstanceOf(AccessDeniedError);
    await expect(createChildDataArchive(as({ kind: "admin", staffId: "staff-1" }), media(), famX)).rejects.toBeInstanceOf(AccessDeniedError);
    await expect(createChildDataArchive(as(retentionJob), media(), famX)).rejects.toMatchObject({ reason: "system_not_allowed" });
    expect(await db.select().from(dataExport)).toEqual([]);
  });

  it("cross-family: another family's parent, even with their PIN, can't make this family's ZIP", async () => {
    await expect(createChildDataArchive(as(withPin(actors.parentC)), media(), famX)).rejects.toMatchObject({ reason: "outside_family" });
    expect(await db.select().from(dataExport)).toEqual([]);
  });

  it("refused: too much for one ZIP stores nothing", async () => {
    await db.update(asset).set({ byteSize: maxArchiveBytes + 1 }).where(eq(asset.id, "ax-2"));
    try {
      await expect(createChildDataArchive(as(withPin(parentX)), media(), famX)).rejects.toBeInstanceOf(ArchiveTooLargeError);
    } finally {
      await db.update(asset).set({ byteSize: objects.kid1Drawing2.bytes.byteLength }).where(eq(asset.id, "ax-2"));
    }
    expect(await db.select().from(dataExport)).toEqual([]);
  });

  it("refused: a file whose object doesn't match its size fails the ZIP and leaves nothing behind", async () => {
    await db.update(asset).set({ byteSize: 999 }).where(eq(asset.id, "ax-1"));
    try {
      await expect(createChildDataArchive(as(withPin(parentX)), media(), famX)).rejects.toThrow();
    } finally {
      await db.update(asset).set({ byteSize: objects.kid1Drawing1.bytes.byteLength }).where(eq(asset.id, "ax-1"));
    }
    expect(await db.select().from(dataExport)).toEqual([]);
  });

  it(`refused: more than ${maxArchivesPerDay} ZIPs a day`, async () => {
    await db.insert(auditLog).values(
      Array.from({ length: maxArchivesPerDay }, () => ({ familyId: famX, actorType: "parent" as const, actorId: parentX.parentUserId, action: "child_data.archived", resourceType: "data_export" })),
    );
    await expect(createChildDataArchive(as(withPin(parentX)), media(), famX)).rejects.toBeInstanceOf(ArchiveRateLimitedError);
  });
});

describe("readDataExport (the signed URL, one download)", () => {
  async function download(actor: Actor, token: string) {
    const result = await readDataExport(as(actor), media(), token);
    if (!result.ok) return result;
    return { ...result, bytes: new Uint8Array(await new Response(result.body).arrayBuffer()) };
  }

  it("allowed: the parent with the PIN downloads it once; then it is deleted, object included", async () => {
    const { url } = await createChildDataArchive(as(withPin(parentX)), media(), famX);
    const { row, bytes } = await storedZip(famX);
    const result = await download(withPin(parentX), tokenOf(url));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.size).toBe(row.byteSize);
    expect(result.filename).toMatch(/^storybook-studio-children-\d{4}-\d{2}-\d{2}\.zip$/);
    expect(result.bytes).toEqual(bytes);
    expect(await db.select().from(dataExport)).toEqual([]);
    expect(await bucket.get(row.r2Key)).toBeNull();
    // The link works once: the ZIP is gone, which looks like any missing resource (the route answers 404).
    await expect(download(withPin(parentX), tokenOf(url))).rejects.toMatchObject({ reason: "not_found" });
  });

  it("a download cut short keeps the ZIP for another try", async () => {
    const { url } = await createChildDataArchive(as(withPin(parentX)), media(), famX);
    const result = await readDataExport(as(withPin(parentX)), media(), tokenOf(url));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const reader = result.body.getReader();
    await reader.read();
    await reader.cancel();
    const [row] = await db.select().from(dataExport);
    expect(row?.downloadedAt).toBeNull();
  });

  it("legal hold: a finished download marks the ZIP downloaded but keeps it while the family is on hold", async () => {
    const { url } = await createChildDataArchive(as(withPin(parentX)), media(), famX);
    await db.update(family).set({ legalHold: true }).where(eq(family.id, famX));
    const result = await download(withPin(parentX), tokenOf(url));
    expect(result.ok).toBe(true);
    const rows = await db.select().from(dataExport);
    expect(rows).toHaveLength(1);
    expect(rows[0]?.downloadedAt).not.toBeNull();
    expect(await bucket.get(rows[0]!.r2Key)).not.toBeNull();
  });

  it("denied: without the PIN, even with the token", async () => {
    const { url } = await createChildDataArchive(as(withPin(parentX)), media(), famX);
    await expect(readDataExport(as(parentX), media(), tokenOf(url))).rejects.toMatchObject({ reason: "grown_up_pin_required" });
    expect(await db.select().from(dataExport)).toHaveLength(1);
  });

  it("cross-family: another family's parent with the PIN and the token gets nothing", async () => {
    const { url } = await createChildDataArchive(as(withPin(parentX)), media(), famX);
    await expect(readDataExport(as(withPin(actors.parentC)), media(), tokenOf(url))).rejects.toMatchObject({ reason: "outside_family" });
    await expect(readDataExport(as(withPin(actors.parentA)), media(), tokenOf(url))).rejects.toMatchObject({ reason: "outside_family" });
    expect(await db.select().from(dataExport)).toHaveLength(1);
  });

  it("refused: an expired, tampered or wrong-kind token, and a ZIP past its 24 hours", async () => {
    const { url } = await createChildDataArchive(as(withPin(parentX)), media(), famX);
    const token = tokenOf(url);
    expect(await download(withPin(parentX), `${token.slice(0, -2)}xx`)).toMatchObject({ ok: false, reason: "bad_signature" });
    expect(await download(withPin(parentX), "v1.not-a.token")).toMatchObject({ ok: false });
    const issuedAt = now;
    now = issuedAt + 5 * 60 * 1000 + 1;
    expect(await download(withPin(parentX), token)).toMatchObject({ ok: false, reason: "expired" });
    now = issuedAt;
    await db.update(dataExport).set({ expiresAt: new Date(now - 1) });
    expect(await download(withPin(parentX), token)).toMatchObject({ ok: false, reason: "export_gone" });
  });
});

describe("a deletion while the ZIP is being written (SS-166 review)", () => {
  it("a child deleted mid-upload leaves no ZIP in R2: the object is queued again and deleted", async () => {
    await db.insert(childProfile).values({ id: "kid-x4", familyId: famX, nickname: "Kid X Four", ageBand: "5-8", avatar: "avatar-cat", pinHash: "hash:synthetic" });
    let writtenKey: string | null = null;
    // R2 that runs the parent's deletion of a child (which removes the family's ZIP rows) just before the ZIP lands.
    const racing: MediaBucket = {
      get: (k) => bucket.get(k),
      delete: (k) => bucket.delete(k),
      put: async (k, value, options) => {
        if (k.startsWith("export/")) {
          writtenKey = k;
          await deleteChildProfile(as(withPin(parentX)), media(), "kid-x4");
        }
        return bucket.put(k, value, options);
      },
    };
    await expect(createChildDataArchive(as(withPin(parentX)), { ...media(), bucket: racing }, famX)).rejects.toBeInstanceOf(ArchiveInterruptedError);
    expect(writtenKey).not.toBeNull();
    expect(await bucket.get(writtenKey!)).toBeNull();
    expect(await db.select().from(dataExport)).toEqual([]);
    expect(await db.select().from(mediaDeletion).where(eq(mediaDeletion.r2Key, writtenKey!))).toEqual([]);
    expect(await db.select().from(auditLog).where(and(eq(auditLog.familyId, famX), eq(auditLog.action, "child_data.archived")))).toEqual([]);
  });
});

describe("a deletion that finished before the ZIP was registered (SS-166 review)", () => {
  it("a child gone since the snapshot (no media of their own) fails the ZIP and leaves nothing behind", async () => {
    await db.insert(childProfile).values({ id: "kid-x5", familyId: famX, nickname: "Kid X Five", ageBand: "5-8", avatar: "avatar-cat", pinHash: "hash:synthetic" });
    let writtenKey: string | null = null;
    // The child's deletion landed after exportChildData read them but before the ZIP's row existed,
    // so nothing removed the row: here, the profile is removed while the ZIP is written.
    const late: MediaBucket = {
      get: (k) => bucket.get(k),
      delete: (k) => bucket.delete(k),
      put: async (k, value, options) => {
        if (k.startsWith("export/")) {
          writtenKey = k;
          await db.delete(childProfile).where(eq(childProfile.id, "kid-x5"));
        }
        return bucket.put(k, value, options);
      },
    };
    await expect(createChildDataArchive(as(withPin(parentX)), { ...media(), bucket: late }, famX)).rejects.toBeInstanceOf(ArchiveInterruptedError);
    expect(writtenKey).not.toBeNull();
    expect(await bucket.get(writtenKey!)).toBeNull();
    expect(await db.select().from(dataExport)).toEqual([]);
    expect(await db.select().from(mediaDeletion).where(eq(mediaDeletion.r2Key, writtenKey!))).toEqual([]);
  });
});

describe("deleting with the child's data", () => {
  it("deleting a child deletes the family's ZIP and its object", async () => {
    // A throwaway child in family X, so the shared seed stays.
    await db.insert(childProfile).values({ id: "kid-x3", familyId: famX, nickname: "Kid X Three", ageBand: "5-8", avatar: "avatar-cat", pinHash: "hash:synthetic" });
    await createChildDataArchive(as(withPin(parentX)), media(), famX);
    const { row } = await storedZip(famX);
    await deleteChildProfile(as(withPin(parentX)), media(), "kid-x3");
    expect(await db.select().from(dataExport)).toEqual([]);
    expect(await bucket.get(row.r2Key)).toBeNull();
    expect(await db.select().from(mediaDeletion).where(eq(mediaDeletion.r2Key, row.r2Key))).toEqual([]);
  });
});

describe("purgeDataExports (the nightly retention rule, retention.purgeDataExports)", () => {
  async function insertExport(id: string, familyId: string, fields: { expiresAt: Date; downloadedAt?: Date }) {
    const r2Key = `export/00000000-0000-4000-8000-${id.padStart(12, "0")}`;
    await putObject(r2Key, bytesOf(9, 10), "application/zip");
    await db.insert(dataExport).values({ id, familyId, r2Key, byteSize: 10, createdAt: new Date(fields.expiresAt.getTime() - 86_400_000), ...fields });
    return r2Key;
  }

  it("allowed: the retention job deletes downloaded and 24-hour-old ZIPs, keeps fresh ones and a held family's", async () => {
    const at = new Date();
    const expired = await insertExport("1", famX, { expiresAt: new Date(at.getTime() - 1) });
    const downloaded = await insertExport("2", actors.parentA.familyId, { expiresAt: new Date(at.getTime() + 3_600_000), downloadedAt: at });
    const fresh = await insertExport("3", actors.parentC.familyId, { expiresAt: new Date(at.getTime() + 3_600_000) });
    const heldFamily = "fam-held-x";
    await db.insert(family).values({ id: heldFamily, legalHold: true });
    const held = await insertExport("4", heldFamily, { expiresAt: new Date(at.getTime() - 1) });

    expect(await purgeDataExports(as(retentionJob), bucket, at)).toEqual({ deleted: 2, held: 1 });
    const left = await db.select({ r2Key: dataExport.r2Key }).from(dataExport);
    expect(left.map((r) => r.r2Key).sort()).toEqual([fresh, held].sort());
    expect(await bucket.get(expired)).toBeNull();
    expect(await bucket.get(downloaded)).toBeNull();
    expect(await bucket.get(fresh)).not.toBeNull();
    expect(await bucket.get(held)).not.toBeNull();
  });

  it("denied: a parent, even with the PIN, and the backup job", async () => {
    await expect(purgeDataExports(as(withPin(parentX)), bucket)).rejects.toMatchObject({ reason: "system_only" });
    await expect(purgeDataExports(as(backupJob), bucket)).rejects.toMatchObject({ reason: "system_not_allowed" });
  });

  it("cross-family: a parent can't purge another family's ZIP either", async () => {
    const r2Key = await insertExport("5", famX, { expiresAt: new Date(Date.now() - 1) });
    await expect(purgeDataExports(as(withPin(actors.parentC)), bucket)).rejects.toMatchObject({ reason: "system_only" });
    expect(await db.select().from(dataExport).where(and(eq(dataExport.r2Key, r2Key)))).toHaveLength(1);
  });
});
