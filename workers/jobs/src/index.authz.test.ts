import path from "node:path";
import { fileURLToPath } from "node:url";
import { getPlatformProxy } from "wrangler";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import worker from "./index";
import { backupCron, retentionCron } from "./queues";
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
});

afterAll(async () => {
  await dispose();
});

function env(sent: unknown[]): Env {
  return { DB: bindings.DB, BACKUPS: bindings.BACKUPS, MEDIA: bindings.MEDIA, APP_ENV: "local", RETENTION_QUEUE: { send: (b: unknown) => Promise.resolve(void sent.push(b)) } };
}

describe("jobs Worker scheduled()", () => {
  it("runs the backup on the backup cron, and it fails closed without the export token", async () => {
    const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const sent: unknown[] = [];
    await expect(worker.scheduled({ cron: backupCron, scheduledTime: Date.now() }, env(sent))).rejects.toMatchObject({ name: "BackupNotConfiguredError" });
    expect(sent).toEqual([]);
    expect(errors.mock.calls.flat().join("\n")).toContain('"event":"backup.failed"');
    errors.mockRestore();
    expect((await bindings.BACKUPS.list({ prefix: "d1/" })).objects).toEqual([]);
  });

  it("the retention cron only enqueues the sweep: it never runs the backup", async () => {
    const info = vi.spyOn(console, "log").mockImplementation(() => undefined);
    const sent: unknown[] = [];
    await worker.scheduled({ cron: retentionCron, scheduledTime: Date.now() }, env(sent));
    expect(sent).toHaveLength(1);
    expect((await bindings.BACKUPS.list({ prefix: "d1/" })).objects).toEqual([]);
    info.mockRestore();
  });
});
