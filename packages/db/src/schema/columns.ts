import { sql, type SQL } from "drizzle-orm";
import { integer, text, type AnySQLiteColumn } from "drizzle-orm/sqlite-core";

// Shared column builders and helpers for the schema files.

/** Primary key: a random UUID generated in the app (Workers and Node both have crypto.randomUUID). */
export const id = () =>
  text("id")
    .primaryKey()
    .$defaultFn(() => crypto.randomUUID());

/** A timestamp stored as integer milliseconds since the epoch. */
export const timestamp = (name: string) => integer(name, { mode: "timestamp_ms" });

/** created_at / updated_at, set by the app. */
export const timestamps = () => ({
  createdAt: timestamp("created_at")
    .notNull()
    .$defaultFn(() => new Date()),
  updatedAt: timestamp("updated_at")
    .notNull()
    .$defaultFn(() => new Date())
    .$onUpdateFn(() => new Date()),
});

/**
 * SQL for a CHECK constraint that keeps a text column inside a fixed set of
 * values. Drizzle's `text({ enum })` is type-level only, so every enum column
 * also gets one of these, enforced by SQLite (D1) itself.
 *
 * The values are compile-time constants from ./enums.ts, never user input, so
 * inlining them as literals is safe.
 */
export function oneOf(column: AnySQLiteColumn, values: readonly string[]): SQL {
  for (const value of values) {
    if (!/^[a-z0-9_.-]+$/.test(value)) {
      throw new Error(`Enum value not allowed in a CHECK constraint: ${value}`);
    }
  }
  const list = values.map((value) => `'${value}'`).join(", ");
  return sql`${column} in (${sql.raw(list)})`;
}
