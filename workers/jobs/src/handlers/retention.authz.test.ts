import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { getPlatformProxy } from "wrangler";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { retentionJob } from "../messages";
import type { Env, MediaR2Binding } from "../runtime";
import { memoryLogger, retentionBody } from "../../test/helpers";
import { createRetentionHandler, deletedMediaRule, handleRetention, RetentionRuleFailedError, retentionActor } from "./retention";

// Authorization test for the nightly retention sweep (SS-66), on a local D1
// and a local R2 from this Worker's wrangler.jsonc (Miniflare, in memory).
// The sweep acts as the retention system actor; the policy allows it
// `media.purge` (the media deletion queue) and denies it every family action
// (packages/policy: the `retention` column of the exhaustive matrix).
// Allowed: queued objects are deleted from R2 and the queue. Denied: the same
// rule run as another job is refused and deletes nothing. Cross-family cases
// don't apply to the queue (it holds R2 keys only, no family); the policy
// denies this actor every family-scoped action. Synthetic data only.

const here = path.dirname(fileURLToPath(import.meta.url));
const workerRoot = path.resolve(here, "..", "..");
const migrationsDir = path.resolve(workerRoot, "..", "..", "packages", "db", "migrations");

interface D1Like {
  prepare(sql: string): { bind(...values: unknown[]): { run(): Promise<unknown>; all(): Promise<{ results: unknown[] }> }; run(): Promise<unknown> };
}

let db: D1Like;
let media: MediaR2Binding;
let dispose: () => Promise<void>;

const job = retentionJob.parse(retentionBody());
const objectKey = (n: number) => `media/00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

function env(): Env {
  const unused = () => Promise.reject(new Error("unused"));
  return {
    APP_ENV: "local",
    RETENTION_QUEUE: { send: () => Promise.resolve() },
    DB: db,
    BACKUPS: { put: unused, list: unused, delete: unused },
    MEDIA: media,
  };
}

async function queue(r2Key: string) {
  await media.put(r2Key, new Uint8Array([1]).buffer, { httpMetadata: { contentType: "image/png" }, onlyIf: { etagDoesNotMatch: "*" } });
  await db.prepare("INSERT INTO media_deletion (r2_key, request_id, requested_at) VALUES (?, ?, ?)").bind(r2Key, "req-synthetic", Date.now()).run();
}

async function queued(): Promise<unknown[]> {
  return (await db.prepare("SELECT r2_key FROM media_deletion").bind().all()).results;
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
}, 60_000);

afterAll(async () => {
  await dispose();
});

describe("retention sweep: the media deletion queue (SS-66)", () => {
  it("acts as the retention job, never the backup job", () => {
    expect(retentionActor).toEqual({ kind: "system", job: "retention" });
  });

  it("allowed: deletes every queued object from R2 and empties the queue", async () => {
    await queue(objectKey(1));
    await queue(objectKey(2));
    const log = memoryLogger();
    await handleRetention(job, { env: env(), log, attempt: 1 });
    expect(await media.get(objectKey(1))).toBeNull();
    expect(await media.get(objectKey(2))).toBeNull();
    expect(await queued()).toEqual([]);
    expect(log.entries.find((e) => e.event === "retention.rule.completed")).toMatchObject({ fields: { rule: "deleted-media", deleted: 2 } });
  });

  it("an R2 failure fails the sweep (retry, then alert) and keeps the key queued", async () => {
    await queue(objectKey(3));
    const broken: MediaR2Binding = { ...media, get: (k) => media.get(k), put: (...a) => media.put(...a), delete: () => Promise.reject(new Error("synthetic R2 outage")) };
    const log = memoryLogger();
    await expect(handleRetention(job, { env: { ...env(), MEDIA: broken }, log, attempt: 1 })).rejects.toBeInstanceOf(RetentionRuleFailedError);
    expect(log.entries.find((e) => e.event === "retention.rule.failed")).toMatchObject({ level: "error", fields: { rule: "deleted-media", alert: true } });
    expect(await queued()).toHaveLength(1);
    expect(await media.get(objectKey(3))).not.toBeNull();
  });

  it("denied: the same rule run as the backup job is refused and deletes nothing", async () => {
    const { createDatabase, purgeDeletedMedia } = await import("@storybook-studio/db/access");
    const access = { db: createDatabase(db as never), actor: { kind: "system", job: "backup" } as const };
    await expect(purgeDeletedMedia(access, media)).rejects.toMatchObject({ reason: "system_not_allowed" });
    expect(await queued()).toHaveLength(1);
    // The real rule (as the retention job) then clears it.
    await createRetentionHandler([deletedMediaRule])(job, { env: env(), log: memoryLogger(), attempt: 2 });
    expect(await queued()).toEqual([]);
  });
});
