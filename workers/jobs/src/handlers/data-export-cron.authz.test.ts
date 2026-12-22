import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { retentionPeriods } from "@storybook-studio/policy";
import { getPlatformProxy } from "wrangler";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { cronTasksAt, crons, hourlyCron } from "../queues";
import type { Env, MediaR2Binding } from "../runtime";
import { memoryLogger } from "../../test/helpers";
import { handleDataExportCron } from "./data-export-cron";

// Authorization test for the hourly download-ZIP clean-up (SS-166), on a
// local D1 and a local R2 from this Worker's wrangler.jsonc (Miniflare, in
// memory). The cron acts as the retention system actor, which the policy
// allows `retention.purgeDataExports` (and denies every family action); the
// actor comes from the cron, never a request. Allowed: expired and
// downloaded ZIPs are deleted, fresh ones and a held family's kept. Denied:
// the same purge as another job or a parent (any family's) deletes nothing.
// Synthetic data only.

const here = path.dirname(fileURLToPath(import.meta.url));
const workerRoot = path.resolve(here, "..", "..");
const migrationsDir = path.resolve(workerRoot, "..", "..", "packages", "db", "migrations");

interface D1Like {
  prepare(sql: string): { bind(...values: unknown[]): { run(): Promise<unknown>; all(): Promise<{ results: unknown[] }> }; run(): Promise<unknown> };
}

let db: D1Like;
let media: MediaR2Binding;
let dispose: () => Promise<void>;
const hour = 3_600_000;
const exportKey = (n: number) => `export/00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const event = { cron: hourlyCron, scheduledTime: Date.now() };

function env(bucket: MediaR2Binding = media): Env {
  const unused = () => Promise.reject(new Error("unused"));
  return { APP_ENV: "local", RETENTION_QUEUE: { send: unused }, DB: db, BACKUPS: { put: unused, list: unused, delete: unused }, MEDIA: bucket, BOOK_ROOM: { idFromName: () => { throw new Error("unused"); }, get: () => { throw new Error("unused"); } } };
}

async function exec(sql: string, ...values: unknown[]) {
  await db.prepare(sql).bind(...values).run();
}

async function zip(n: number, familyId: string, expiresAt: number, downloadedAt: number | null = null) {
  await media.put(exportKey(n), new Uint8Array([1]).buffer, { httpMetadata: { contentType: "application/zip" }, onlyIf: { etagDoesNotMatch: "*" } });
  await exec(
    "INSERT INTO data_export (id, family_id, r2_key, byte_size, created_at, expires_at, downloaded_at) VALUES (?, ?, ?, 1, ?, ?, ?)",
    `zip-${n}`,
    familyId,
    exportKey(n),
    expiresAt - 23 * hour,
    expiresAt,
    downloadedAt,
  );
}

async function zipIds(): Promise<unknown[]> {
  return (await db.prepare("SELECT id FROM data_export ORDER BY id").bind().all()).results;
}

beforeAll(async () => {
  const proxy = await getPlatformProxy<{ DB: D1Like; MEDIA: MediaR2Binding }>({ configPath: path.join(workerRoot, "wrangler.jsonc"), persist: false });
  db = proxy.env.DB;
  media = proxy.env.MEDIA;
  dispose = () => proxy.dispose();
  for (const file of readdirSync(migrationsDir).filter((f) => f.endsWith(".sql")).sort()) {
    for (const statement of readFileSync(path.join(migrationsDir, file), "utf8").split("--> statement-breakpoint")) {
      if (statement.trim()) await db.prepare(statement).run();
    }
  }
  await exec("INSERT INTO family (id, legal_hold, created_at, updated_at) VALUES ('fam-h1', 0, 0, 0), ('fam-h2', 0, 0, 0), ('fam-h3', 1, 0, 0)");
}, 60_000);

afterAll(async () => {
  await dispose();
});

describe("hourly download-ZIP clean-up (SS-166)", () => {
  it("runs every hour, as often as the posted 24 hours needs", () => {
    expect(crons).toEqual([hourlyCron]);
    expect(hourlyCron).toMatch(/^\d{1,2} \* \* \* \*$/);
    for (let hour = 0; hour < 24; hour++) expect(cronTasksAt(Date.UTC(2026, 11, 14, hour, 17))).toContain("data-exports");
    expect(retentionPeriods.dataExportSweepHours).toBe(1);
  });

  it("allowed: deletes expired and downloaded ZIPs (object and row), keeps fresh ones and a held family's", async () => {
    const now = Date.now();
    await zip(1, "fam-h1", now - 1);
    await zip(2, "fam-h2", now + hour, now);
    await zip(3, "fam-h2", now + hour);
    await zip(4, "fam-h3", now - 1);
    const log = memoryLogger();
    await handleDataExportCron(event, env(), log);
    expect(await zipIds()).toEqual([{ id: "zip-3" }, { id: "zip-4" }]);
    expect(await media.get(exportKey(1))).toBeNull();
    expect(await media.get(exportKey(2))).toBeNull();
    expect(await media.get(exportKey(3))).not.toBeNull();
    expect(log.entries.find((e) => e.event === "retention.data_exports.completed")).toMatchObject({ fields: { deleted: 2, held: 1 } });
  });

  it("an R2 failure alerts and fails the scheduled run, keeping the row for the next hour", async () => {
    await zip(5, "fam-h1", Date.now() - 1);
    const broken: MediaR2Binding = { ...media, get: (k) => media.get(k), put: (...a) => media.put(...a), delete: () => Promise.reject(new Error("synthetic R2 outage")) };
    const log = memoryLogger();
    await expect(handleDataExportCron(event, env(broken), log)).rejects.toThrow();
    expect(log.entries.find((e) => e.event === "retention.data_exports.failed")).toMatchObject({ level: "error", fields: { alert: true } });
    expect(await zipIds()).toContainEqual({ id: "zip-5" });
  });

  it("denied: the purge as the backup job, or as a parent of any family, deletes nothing", async () => {
    const { createDatabase, purgeDataExports } = await import("@storybook-studio/db/access");
    const database = createDatabase(db as never);
    await expect(purgeDataExports({ db: database, actor: { kind: "system", job: "backup" } }, media)).rejects.toMatchObject({ reason: "system_not_allowed" });
    // Cross-family: the parent of family h2, with the PIN, can't delete family h1's ZIP.
    await expect(purgeDataExports({ db: database, actor: { kind: "parent", parentUserId: "parent-h2", familyId: "fam-h2", grownUpPinVerified: true } }, media)).rejects.toMatchObject({
      reason: "system_only",
    });
    expect(await zipIds()).toContainEqual({ id: "zip-5" });
  });

  // SS-104: the parents' screen PDFs of books go in the same hourly run.
  it("allowed: deletes expired, failed and out-of-date book PDFs (object and row), keeps a current one and a held family's", async () => {
    const now = Date.now();
    await exec("INSERT INTO book (id, family_id, title, mode, status, content_revision, last_edited_at, created_at, updated_at) VALUES ('book-h1', 'fam-h1', 'Synthetic', 'parent', 'approved', 3, 0, 0, 0), ('book-h3', 'fam-h3', 'Synthetic', 'parent', 'approved', 0, 0, 0, 0)");
    const pdf = async (n: number, bookId: string, familyId: string, revision: number, expiresAt: number, status = "ready") => {
      await media.put(exportKey(n), new Uint8Array([1]).buffer, { httpMetadata: { contentType: "application/pdf" }, onlyIf: { etagDoesNotMatch: "*" } });
      await exec(
        "INSERT INTO book_pdf (id, family_id, book_id, content_revision, status, r2_key, byte_size, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?)",
        `pdf-${n}`,
        familyId,
        bookId,
        revision,
        status,
        exportKey(n),
        expiresAt - 23 * hour,
        expiresAt,
      );
    };
    await pdf(11, "book-h1", "fam-h1", 3, now - 1); // expired
    await pdf(12, "book-h1", "fam-h1", 2, now + hour); // an older version of the book
    await pdf(13, "book-h1", "fam-h1", 3, now + hour, "failed");
    await pdf(14, "book-h1", "fam-h1", 3, now + hour); // current
    await pdf(15, "book-h3", "fam-h3", 0, now - 1); // expired, family on legal hold
    const log = memoryLogger();
    await handleDataExportCron(event, env(), log);
    const ids = (await db.prepare("SELECT id FROM book_pdf ORDER BY id").bind().all()).results;
    expect(ids).toEqual([{ id: "pdf-14" }, { id: "pdf-15" }]);
    for (const n of [11, 12, 13]) expect(await media.get(exportKey(n))).toBeNull();
    expect(await media.get(exportKey(14))).not.toBeNull();
    expect(log.entries.find((e) => e.event === "retention.book_pdfs.completed")).toMatchObject({ fields: { deleted: 3, held: 1 } });
    // The delete trigger's queue rows for the objects already deleted are cleared too.
    const queued = (await db.prepare("SELECT r2_key FROM media_deletion WHERE request_id LIKE 'book-pdf:%'").bind().all()).results;
    expect(queued).toEqual([]);
  });

  // SS-103: the records of family share links that no longer work go in the same hourly run.
  it("allowed: deletes expired, turned-off and out-of-date share links, keeps a working one and a held family's", async () => {
    const now = Date.now();
    const link = (id: string, bookId: string, familyId: string, revision: number, expiresAt: number, revokedAt: number | null = null) =>
      exec("INSERT INTO share_link (id, family_id, book_id, token_hash, content_revision, created_at, expires_at, revoked_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)", id, familyId, bookId, `synthetic-hash-${id}`, revision, now - hour, expiresAt, revokedAt);
    await link("link-expired", "book-h1", "fam-h1", 3, now - 1);
    await link("link-off", "book-h1", "fam-h1", 3, now + hour, now - 1);
    await link("link-old", "book-h1", "fam-h1", 2, now + hour);
    await link("link-works", "book-h1", "fam-h1", 3, now + hour);
    await link("link-held", "book-h3", "fam-h3", 0, now - 1);
    const log = memoryLogger();
    await handleDataExportCron(event, env(), log);
    const left = async () => (await db.prepare("SELECT id FROM share_link ORDER BY id").bind().all()).results;
    expect(await left()).toEqual([{ id: "link-held" }, { id: "link-works" }]);
    expect(log.entries.find((e) => e.event === "retention.share_links.completed")).toMatchObject({ fields: { deleted: 3, held: 1 } });

    // Denied: another job, or a parent of any family, deletes nothing.
    const { createDatabase, purgeShareLinks } = await import("@storybook-studio/db/access");
    const database = createDatabase(db as never);
    await expect(purgeShareLinks({ db: database, actor: { kind: "system", job: "print" } })).rejects.toMatchObject({ reason: "system_not_allowed" });
    await expect(purgeShareLinks({ db: database, actor: { kind: "parent", parentUserId: "parent-h2", familyId: "fam-h2", grownUpPinVerified: true } })).rejects.toMatchObject({ reason: "system_only" });
    expect(await left()).toHaveLength(2);
  });

  it("denied: the book-PDF purge as the print job, or as a parent of any family, deletes nothing", async () => {
    const { createDatabase, purgeBookPdfs } = await import("@storybook-studio/db/access");
    const database = createDatabase(db as never);
    await expect(purgeBookPdfs({ db: database, actor: { kind: "system", job: "print" } }, media)).rejects.toMatchObject({ reason: "system_not_allowed" });
    await expect(purgeBookPdfs({ db: database, actor: { kind: "parent", parentUserId: "parent-h2", familyId: "fam-h2", grownUpPinVerified: true } }, media)).rejects.toMatchObject({
      reason: "system_only",
    });
    const ids = (await db.prepare("SELECT id FROM book_pdf ORDER BY id").bind().all()).results;
    expect(ids).toEqual([{ id: "pdf-14" }, { id: "pdf-15" }]);
  });
});
