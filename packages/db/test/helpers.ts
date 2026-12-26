import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

const migrationsDir = join(import.meta.dirname, "..", "migrations");

/**
 * A fresh in-memory SQLite database with every migration applied in order,
 * the way Wrangler applies them to D1. Foreign keys are on, as they are in D1.
 */
export function migratedDb(): DatabaseSync {
  const db = new DatabaseSync(":memory:");
  db.exec("PRAGMA foreign_keys = ON;");
  migrate(db);
  return db;
}

/** Applies the migrations whose file name is in [`from`, `before`), for a test that needs rows from before a migration. */
export function migrate(db: DatabaseSync, { from = "", before = "~" }: { readonly from?: string; readonly before?: string } = {}): void {
  const files = readdirSync(migrationsDir)
    .filter((f) => f.endsWith(".sql") && f >= from && f < before)
    .sort();
  for (const file of files) {
    const sql = readFileSync(join(migrationsDir, file), "utf8");
    for (const statement of sql.split("--> statement-breakpoint")) {
      if (statement.trim()) db.exec(statement);
    }
  }
}

export function columnsOf(db: DatabaseSync, table: string): string[] {
  const rows = db.prepare(`PRAGMA table_info(${JSON.stringify(table)})`).all();
  return rows.map((row) => String(row.name));
}

export function foreignKeysOf(db: DatabaseSync, table: string): { from: string; table: string }[] {
  const rows = db.prepare(`PRAGMA foreign_key_list(${JSON.stringify(table)})`).all();
  return rows.map((row) => ({ from: String(row.from), table: String(row.table) }));
}

export function count(db: DatabaseSync, table: string): number {
  const row = db.prepare(`SELECT count(*) AS n FROM ${JSON.stringify(table)}`).get();
  return Number(row?.n);
}

const now = Date.now();

/** Inserts a family with one parent, one child and one book. Synthetic data only. */
export function seedFamily(db: DatabaseSync, prefix: string) {
  const ids = {
    family: `${prefix}-family`,
    parent: `${prefix}-parent`,
    child: `${prefix}-child`,
    book: `${prefix}-book`,
  };
  db.prepare("INSERT INTO family (id, created_at, updated_at) VALUES (?, ?, ?)").run(ids.family, now, now);
  db.prepare(
    "INSERT INTO parent_user (id, family_id, name, email, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)",
  ).run(ids.parent, ids.family, "Test Parent", `${prefix}@example.test`, now, now);
  db.prepare(
    "INSERT INTO child_profile (id, family_id, nickname, age_band, avatar, pin_hash, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
  ).run(ids.child, ids.family, "Kid A", "5-8", "avatar-fox", "hash:synthetic", now, now);
  db.prepare(
    "INSERT INTO book (id, family_id, mode, last_edited_at, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)",
  ).run(ids.book, ids.family, "kid", now, now, now);
  return ids;
}

export { now };
