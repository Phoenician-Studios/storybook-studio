import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { BackupBucket, D1ExportClient } from "@storybook-studio/db/access";
import { getPlatformProxy } from "wrangler";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { backupCron } from "../queues";
import type { Env } from "../runtime";
import { memoryLogger } from "../../test/helpers";
import { handleBackupCron } from "./backup-cron";

// Authorization test for the nightly backup cron (SS-35), on a local D1 and a
// local R2 from this Worker's wrangler.jsonc (Miniflare, in memory). The cron
// acts as the backup system actor, which the policy allows to export the
// database and nothing else (packages/policy: database.backup, and the
// system-actor rows of the exhaustive matrix). Here: the allowed path stores
// an export; a misconfigured or failing export alerts and stores nothing.
// Family-scoped (cross-family) cases don't apply: the backup is the whole
// database, and the policy denies the job every family action.
// Synthetic data only; the export API is faked.

const here = path.dirname(fileURLToPath(import.meta.url));
const workerRoot = path.resolve(here, "..", "..");
const migrationsDir = path.resolve(workerRoot, "..", "..", "packages", "db", "migrations");

interface D1Like {
  prepare(sql: string): { run(): Promise<unknown> };
}

let db: D1Like;
let bucket: BackupBucket;
let dispose: () => Promise<void>;

const dump = "CREATE TABLE synthetic (id TEXT);\n";
const exporter: D1ExportClient = { exportDatabase: () => Promise.resolve({ signedUrl: "https://export.example.test/x.sql", atBookmark: "bm-synthetic" }) };
const download = (() => Promise.resolve(new Response(dump))) as unknown as typeof fetch;

function env(): Env {
  return {
    APP_ENV: "local",
    RETENTION_QUEUE: { send: () => Promise.resolve() },
    BOOK_ROOM: { idFromName: () => { throw new Error("unused"); }, get: () => { throw new Error("unused"); } },
    DB: db,
    BACKUPS: bucket,
    // The backup never touches media.
    MEDIA: { get: () => Promise.reject(new Error("unused")), put: () => Promise.reject(new Error("unused")), delete: () => Promise.reject(new Error("unused")) },
  };
}

async function stored(): Promise<string[]> {
  return (await bucket.list({ prefix: "d1/" })).objects.map((o) => o.key);
}

beforeAll(async () => {
  const proxy = await getPlatformProxy<{ DB: D1Like; BACKUPS: BackupBucket }>({ configPath: path.join(workerRoot, "wrangler.jsonc"), persist: false });
  db = proxy.env.DB;
  bucket = proxy.env.BACKUPS;
  dispose = () => proxy.dispose();
  for (const file of readdirSync(migrationsDir).filter((f) => f.endsWith(".sql")).sort()) {
    for (const statement of readFileSync(path.join(migrationsDir, file), "utf8").split("--> statement-breakpoint")) {
      if (statement.trim()) await db.prepare(statement).run();
    }
  }
});

afterAll(async () => {
  await dispose();
});

beforeEach(async () => {
  const keys = await stored();
  if (keys.length > 0) await bucket.delete(keys);
});

describe("backup cron", () => {
  const event = { cron: backupCron, scheduledTime: Date.UTC(2026, 11, 14, 9, 41) };

  it("allowed: the backup job exports the database to the backups bucket", async () => {
    const log = memoryLogger();
    await handleBackupCron(event, env(), log, { exporter, fetch: download });
    expect(await stored()).toHaveLength(1);
    expect(log.entries).toEqual([
      { level: "info", event: "backup.completed", fields: expect.objectContaining({ bytes: dump.length, deleted: 0 }) as unknown },
    ]);
  });

  it("denied: without the export token it stores nothing, alerts and fails the run", async () => {
    const log = memoryLogger();
    await expect(handleBackupCron(event, env(), log, { fetch: download })).rejects.toMatchObject({ name: "BackupNotConfiguredError" });
    expect(await stored()).toEqual([]);
    expect(log.entries).toEqual([{ level: "error", event: "backup.failed", fields: { error: "BackupNotConfiguredError", alert: true } }]);
  });

  it("a failed download stores nothing and alerts by error class only", async () => {
    const log = memoryLogger();
    const refused = (() => Promise.resolve(new Response("denied", { status: 403 }))) as unknown as typeof fetch;
    await expect(handleBackupCron(event, env(), log, { exporter, fetch: refused })).rejects.toMatchObject({ name: "BackupExportError" });
    expect(await stored()).toEqual([]);
    expect(JSON.stringify(log.entries)).not.toContain("example.test");
  });
});
