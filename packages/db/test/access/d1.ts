import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { getPlatformProxy } from "wrangler";
import { createDatabase, type D1Client, type Database } from "../../src/access";

const packageDir = join(import.meta.dirname, "..", "..");
const migrationsDir = join(packageDir, "migrations");

interface D1Like {
  prepare(sql: string): { run(): Promise<unknown> };
}

/**
 * A fresh, in-memory local D1 (Miniflare, via Wrangler) with every migration
 * applied: the same engine the Worker runs on, with foreign keys on. Uses the
 * local-only wrangler.jsonc in this package and never touches a real database.
 */
export async function localD1(): Promise<{ db: Database; dispose: () => Promise<void> }> {
  const proxy = await getPlatformProxy<{ DB: D1Like }>({
    configPath: join(packageDir, "wrangler.jsonc"),
    persist: false,
  });
  const d1 = proxy.env.DB;
  const files = readdirSync(migrationsDir)
    .filter((f) => f.endsWith(".sql"))
    .sort();
  for (const file of files) {
    const sql = readFileSync(join(migrationsDir, file), "utf8");
    for (const statement of sql.split("--> statement-breakpoint")) {
      if (statement.trim()) await d1.prepare(statement).run();
    }
  }
  return { db: createDatabase(d1 as D1Client), dispose: () => proxy.dispose() };
}
