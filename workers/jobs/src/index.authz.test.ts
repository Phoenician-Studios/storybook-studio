import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { getPlatformProxy } from "wrangler";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import worker from "./index";
import { hourlyCron } from "./queues";
import type { D1Binding, Env, MediaR2Binding, R2Binding } from "./runtime";

// Authorization test for the Worker entry (SS-35): its scheduled() handler
// routes the backup cron to the backup handler, which acts only as the backup
// system actor through @storybook-studio/db/access (see
// handlers/backup-cron.authz.test.ts for the allowed and failure paths). No
// request or message can choose the actor: it comes from the cron schedule.
// Queue batches never reach data access yet. Synthetic data only.

const here = path.dirname(fileURLToPath(import.meta.url));
let dispose: () => Promise<void>;
let bindings: { DB: D1Binding; BACKUPS: R2Binding; MEDIA: MediaR2Binding };

beforeAll(async () => {
  const proxy = await getPlatformProxy<{ DB: D1Binding; BACKUPS: R2Binding; MEDIA: MediaR2Binding }>({ configPath: path.join(here, "..", "wrangler.jsonc"), persist: false });
  bindings = proxy.env;
  dispose = () => proxy.dispose();
  // The schema, for the ZIP clean-up's query (SS-166).
  const d1 = proxy.env.DB as unknown as { prepare(sql: string): { run(): Promise<unknown> } };
  const migrationsDir = path.resolve(here, "..", "..", "..", "packages", "db", "migrations");
  for (const file of readdirSync(migrationsDir).filter((f) => f.endsWith(".sql")).sort()) {
    for (const statement of readFileSync(path.join(migrationsDir, file), "utf8").split("--> statement-breakpoint")) {
      if (statement.trim()) await d1.prepare(statement).run();
    }
  }
}, 60_000);

afterAll(async () => {
  await dispose();
});

function env(sent: unknown[]): Env {
  return { DB: bindings.DB, BACKUPS: bindings.BACKUPS, MEDIA: bindings.MEDIA, APP_ENV: "local", RETENTION_QUEUE: { send: (b: unknown) => Promise.resolve(void sent.push(b)) }, BOOK_ROOM: { idFromName: () => { throw new Error("unused"); }, get: () => { throw new Error("unused"); } } };
}

describe("jobs Worker scheduled()", () => {
  it("runs the backup in its hour, and it fails closed without the export token", async () => {
    const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const sent: unknown[] = [];
    await expect(worker.scheduled({ cron: hourlyCron, scheduledTime: Date.UTC(2026, 11, 14, 9, 17) }, env(sent))).rejects.toMatchObject({ name: "BackupNotConfiguredError" });
    expect(sent).toEqual([]);
    expect(errors.mock.calls.flat().join("\n")).toContain('"event":"backup.failed"');
    errors.mockRestore();
    expect((await bindings.BACKUPS.list({ prefix: "d1/" })).objects).toEqual([]);
  });

  it("the hourly ZIP clean-up (SS-166) runs the purge as the retention job: it enqueues nothing and never runs the backup", async () => {
    const info = vi.spyOn(console, "log").mockImplementation(() => undefined);
    const sent: unknown[] = [];
    await worker.scheduled({ cron: hourlyCron, scheduledTime: Date.UTC(2026, 11, 14, 13, 17) }, env(sent));
    expect(sent).toEqual([]);
    expect(info.mock.calls.flat().join("\n")).toContain('"event":"retention.data_exports.completed"');
    expect((await bindings.BACKUPS.list({ prefix: "d1/" })).objects).toEqual([]);
    info.mockRestore();
  });

  it("the retention hour only enqueues the sweep (and the ZIP clean-up): it never runs the backup", async () => {
    const info = vi.spyOn(console, "log").mockImplementation(() => undefined);
    const sent: unknown[] = [];
    await worker.scheduled({ cron: hourlyCron, scheduledTime: Date.UTC(2026, 11, 14, 8, 17) }, env(sent));
    expect(sent).toHaveLength(1);
    expect((await bindings.BACKUPS.list({ prefix: "d1/" })).objects).toEqual([]);
    info.mockRestore();
  });
});
