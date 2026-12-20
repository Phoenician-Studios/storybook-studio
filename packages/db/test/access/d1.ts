import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { getPlatformProxy } from "wrangler";
import { createDatabase, type BackupBucket, type D1Client, type Database, type MediaBucket } from "../../src/access";

const packageDir = join(import.meta.dirname, "..", "..");
const migrationsDir = join(packageDir, "migrations");

interface D1Statement {
  run(): Promise<unknown>;
}

interface D1Like {
  prepare(sql: string): D1Statement;
  batch(statements: D1Statement[]): Promise<unknown>;
}

/** Every migration's statements, in order, read once per test file. */
const migrationStatements: string[] = readdirSync(migrationsDir)
  .filter((f) => f.endsWith(".sql"))
  .sort()
  .flatMap((file) => readFileSync(join(migrationsDir, file), "utf8").split("--> statement-breakpoint"))
  .filter((statement) => statement.trim() !== "");

/**
 * A fresh, in-memory local D1 (Miniflare, via Wrangler) with every migration
 * applied, and a local in-memory R2 bucket: the same engines the Worker runs
 * on, with foreign keys on. Uses the
 * local-only wrangler.jsonc in this package and never touches a real database.
 */
export async function localD1(): Promise<{ db: Database; bucket: MediaBucket; backups: BackupBucket; dispose: () => Promise<void> }> {
  const proxy = await getPlatformProxy<{ DB: D1Like; MEDIA: MediaBucket; BACKUPS: BackupBucket }>({
    configPath: join(packageDir, "wrangler.jsonc"),
    persist: false,
  });
  const d1 = proxy.env.DB;
  // One batch (one round trip to workerd, one transaction) instead of one
  // round trip per statement: about 1.5 s less per test (SS-197). Same
  // statements, same order; a failing one fails the batch and the test. The
  // migrations' PRAGMA foreign_keys lines are no-ops either way (D1 ignores
  // them), and `npm run db:migrate:local` in CI still applies the files one by
  // one with Wrangler, the way the real databases get them.
  await d1.batch(migrationStatements.map((statement) => d1.prepare(statement)));
  return { db: createDatabase(d1 as D1Client), bucket: proxy.env.MEDIA, backups: proxy.env.BACKUPS, dispose: () => proxy.dispose() };
}
