import type { Actor, AdminActor, SystemActor } from "@storybook-studio/policy";
import { and, desc, eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  AccessDeniedError,
  backupDatabase,
  BackupExportError,
  backupKey,
  BackupNotConfiguredError,
  backupPrefix,
  backupRetentionDays,
  createD1ExportClient,
  pruneDatabaseBackups,
  type AccessContext,
  type BackupBucket,
  type BackupContext,
  type D1ExportClient,
  type Database,
} from "../../src/access";
import { auditLog } from "../../src/schema";
import { localD1 } from "./d1";
import { actors, seed } from "./seed";

// Authorization tests for the nightly database backup (SS-35), against a
// local D1 (for the denial audit rows) and a local R2 bucket. Only the backup
// job may export or prune; parents, children (of any family) and staff are
// denied and audited. The export API is faked: no network, no real database.
// Synthetic data only.

let db: Database;
let bucket: BackupBucket;
let dispose: () => Promise<void>;

const backupJob: SystemActor = { kind: "system", job: "backup" };
const staff: AdminActor = { kind: "admin", staffId: "staff-1" };
const as = (actor: Actor): AccessContext => ({ db, actor });

const day = 86_400_000;
const now = Date.UTC(2026, 11, 14, 9, 41);
const dump = "PRAGMA defer_foreign_keys=TRUE;\nCREATE TABLE synthetic (id TEXT);\n";

const exporter: D1ExportClient = {
  exportDatabase: () => Promise.resolve({ signedUrl: "https://export.example.test/dump.sql", atBookmark: "00000001-synthetic" }),
};
const download = ((): Promise<Response> => Promise.resolve(new Response(dump))) as unknown as typeof fetch;
const context = (overrides: Partial<BackupContext> = {}): BackupContext => ({ bucket, exporter, fetch: download, now: () => now, ...overrides });

async function keys(): Promise<string[]> {
  const page = await bucket.list({ prefix: backupPrefix });
  return page.objects.map((o) => o.key).sort();
}

function actorIdOf(actor: Actor): string {
  switch (actor.kind) {
    case "parent":
      return actor.parentUserId;
    case "child":
      return actor.childProfileId;
    case "admin":
      return actor.staffId;
    case "system":
      return `job:${actor.job}`;
    case "visitor":
      return `share_link:${actor.shareLinkId}`;
  }
}

async function lastAudit(actor: Actor) {
  const [row] = await db
    .select()
    .from(auditLog)
    .where(and(eq(auditLog.actorId, actorIdOf(actor)), eq(auditLog.resourceType, "database")))
    .orderBy(desc(auditLog.occurredAt))
    .limit(1);
  return row;
}

beforeAll(async () => {
  ({ db, backups: bucket, dispose } = await localD1());
  await seed(db);
});

afterAll(async () => {
  await dispose();
});

beforeEach(async () => {
  const existing = await keys();
  if (existing.length > 0) await bucket.delete(existing);
});

describe("backupDatabase", () => {
  it("lets the backup job export the database to the backups bucket", async () => {
    const result = await backupDatabase(as(backupJob), context());
    expect(result).toEqual({ key: backupKey(now), bytes: dump.length, deleted: 0 });
    expect(result.key).toBe("d1/2026-12-14T09-41-00-000Z.sql");
    expect(await keys()).toEqual([result.key]);
  });

  it.each([
    ["a parent of the family", actors.parentA],
    ["a parent of another family", actors.coAuthorB],
    ["a child", actors.childA],
    ["a child of another family", actors.childB],
    ["staff", staff],
  ] as const)("denies %s and audits it", async (_who, actor) => {
    await expect(backupDatabase(as(actor), context())).rejects.toEqual(new AccessDeniedError("system_only"));
    expect(await keys()).toEqual([]);
    const row = await lastAudit(actor);
    expect(row?.action).toBe("authz.denied");
    expect(row?.resourceType).toBe("database");
    expect(row?.metadata).toMatchObject({ attemptedAction: "database.backup", reason: "system_only" });
  });

  it("fails closed when the export token isn't configured", async () => {
    await expect(backupDatabase(as(backupJob), context({ exporter: null }))).rejects.toBeInstanceOf(BackupNotConfiguredError);
    expect(await keys()).toEqual([]);
  });

  it("stores nothing when the download fails or is empty", async () => {
    const failing = (() => Promise.resolve(new Response("nope", { status: 403 }))) as unknown as typeof fetch;
    await expect(backupDatabase(as(backupJob), context({ fetch: failing }))).rejects.toEqual(new BackupExportError("download"));
    const empty = (() => Promise.resolve(new Response(""))) as unknown as typeof fetch;
    await expect(backupDatabase(as(backupJob), context({ fetch: empty }))).rejects.toEqual(new BackupExportError("download"));
    expect(await keys()).toEqual([]);
  });

  it("deletes expired backups first, even when the export then fails", async () => {
    const put = (at: number) =>
      bucket.put(backupKey(at), new TextEncoder().encode(dump).buffer, { httpMetadata: { contentType: "application/sql" }, customMetadata: {} });
    await put(now - (backupRetentionDays + 1) * day);
    await put(now - 1 * day);
    // Local R2 stamps `uploaded` with the real clock, so prune with a clock far enough ahead.
    const later = Date.now() + (backupRetentionDays + 1) * day;
    await expect(backupDatabase(as(backupJob), context({ exporter: null, now: () => later }))).rejects.toBeInstanceOf(BackupNotConfiguredError);
    expect(await keys()).toEqual([]);
  });
});

describe("pruneDatabaseBackups", () => {
  it("keeps backups inside the retention window", async () => {
    await backupDatabase(as(backupJob), context());
    expect(await pruneDatabaseBackups(as(backupJob), context({ now: () => Date.now() + (backupRetentionDays - 1) * day }))).toBe(0);
    expect(await keys()).toHaveLength(1);
    expect(await pruneDatabaseBackups(as(backupJob), context({ now: () => Date.now() + (backupRetentionDays + 1) * day }))).toBe(1);
    expect(await keys()).toEqual([]);
  });

  it.each([
    ["a parent", actors.parentA],
    ["a child of another family", actors.childB],
    ["staff", staff],
  ] as const)("denies %s", async (_who, actor) => {
    await backupDatabase(as(backupJob), context());
    await expect(pruneDatabaseBackups(as(actor), context({ now: () => Date.now() + 365 * day }))).rejects.toBeInstanceOf(AccessDeniedError);
    expect(await keys()).toHaveLength(1);
  });

  it("files a staff denial with no family", async () => {
    await expect(pruneDatabaseBackups(as(staff), context())).rejects.toBeInstanceOf(AccessDeniedError);
    const rows = await db.select().from(auditLog).where(eq(auditLog.actorId, "staff-1"));
    expect(rows.every((r) => r.familyId === null)).toBe(true);
  });
});

describe("createD1ExportClient", () => {
  const accountId = "0123456789abcdef0123456789abcdef";
  const databaseId = "00000000-1111-2222-3333-444444444444";

  function api(responses: unknown[]) {
    const calls: { url: string; body: unknown; auth: string | null }[] = [];
    const fake = ((url: string, init: RequestInit) => {
      calls.push({ url, body: JSON.parse(String(init.body)), auth: new Headers(init.headers).get("authorization") });
      const next = responses.shift();
      return Promise.resolve(next instanceof Response ? next : Response.json(next));
    }) as unknown as typeof fetch;
    return { fake, calls };
  }

  it("polls the export until it completes", async () => {
    const { fake, calls } = api([
      { success: true, result: { at_bookmark: "bm-1", status: "active" } },
      { success: true, result: { at_bookmark: "bm-1", status: "complete", result: { signed_url: "https://export.example.test/x.sql", filename: "x.sql" } } },
    ]);
    const client = createD1ExportClient({ accountId, databaseId, apiToken: "synthetic-token", fetch: fake, sleep: () => Promise.resolve() });
    await expect(client.exportDatabase()).resolves.toEqual({ signedUrl: "https://export.example.test/x.sql", atBookmark: "bm-1" });
    expect(calls.map((c) => c.body)).toEqual([{ output_format: "polling" }, { output_format: "polling", current_bookmark: "bm-1" }]);
    expect(calls[0]?.url).toBe(`https://api.cloudflare.com/client/v4/accounts/${accountId}/d1/database/${databaseId}/export`);
    expect(calls[0]?.auth).toBe("Bearer synthetic-token");
  });

  it("throws typed errors on refusal, export errors and timeouts", async () => {
    const opts = { accountId, databaseId, apiToken: "synthetic-token", sleep: () => Promise.resolve() };
    await expect(createD1ExportClient({ ...opts, fetch: api([new Response("", { status: 403 })]).fake }).exportDatabase()).rejects.toEqual(
      new BackupExportError("start"),
    );
    await expect(
      createD1ExportClient({ ...opts, fetch: api([{ success: true, result: { at_bookmark: "bm", status: "error", error: "x" } }]).fake }).exportDatabase(),
    ).rejects.toEqual(new BackupExportError("status"));
    const active = { success: true, result: { at_bookmark: "bm", status: "active" } };
    await expect(createD1ExportClient({ ...opts, maxPolls: 1, fetch: api([active, active, active]).fake }).exportDatabase()).rejects.toEqual(
      new BackupExportError("timeout"),
    );
  });

  it("refuses malformed account or database IDs", () => {
    expect(() => createD1ExportClient({ accountId: "../x", databaseId, apiToken: "t", fetch })).toThrow(BackupExportError);
  });
});
