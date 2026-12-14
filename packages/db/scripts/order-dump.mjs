// Reorders a D1 SQL export so it restores into an EMPTY database (SS-35).
//
// `wrangler d1 export` and the D1 export API write tables in alphabetical
// order, each CREATE TABLE followed by its rows. Restoring that file as-is
// into a fresh D1 fails as soon as a row references a table that comes later
// (child_profile → family): the local engine checks foreign keys statement by
// statement. This puts the dump in an order that always applies:
//
//   1. PRAGMA defer_foreign_keys=TRUE
//   2. every CREATE TABLE
//   3. every INSERT, table by table, parents before children (foreign keys)
//   4. indexes, triggers and views
//
// Usage: node scripts/order-dump.mjs <export.sql> <ordered.sql>
// See docs/backups.md. Nothing in the file is logged.

import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

/**
 * Split SQL into statements at `;` outside quotes and identifiers.
 * @param {string} sql
 * @returns {string[]}
 */
export function splitStatements(sql) {
  const out = [];
  let start = 0;
  let quote = null;
  for (let i = 0; i < sql.length; i += 1) {
    const ch = sql[i];
    if (quote !== null) {
      if (ch === quote) {
        if (sql[i + 1] === quote) i += 1;
        else quote = null;
      }
    } else if (ch === "'" || ch === '"' || ch === "`") {
      quote = ch;
    } else if (ch === ";") {
      const statement = sql.slice(start, i + 1).trim();
      if (statement !== ";") out.push(statement);
      start = i + 1;
    }
  }
  const rest = sql.slice(start).trim();
  if (rest) out.push(rest);
  return out;
}

const tableName = /^CREATE TABLE(?: IF NOT EXISTS)?\s+[`"]?([\w]+)[`"]?/i;
const insertTable = /^INSERT INTO\s+[`"]?([\w]+)[`"]?/i;
const references = /REFERENCES\s+[`"]?([\w]+)[`"]?/gi;

/**
 * Reorder an export for a restore into an empty database.
 * @param {string} sql the export
 * @returns {{ sql: string, tables: string[], cycles: string[] }} the ordered SQL, the table order, and tables left in a foreign-key cycle (kept in export order; the deferred foreign keys cover them)
 */
export function orderDump(sql) {
  /** @type {Map<string, Set<string>>} */
  const deps = new Map();
  /** @type {Map<string, string>} */
  const creates = new Map();
  /** @type {Map<string, string[]>} */
  const rows = new Map();
  const other = [];
  for (const statement of splitStatements(sql)) {
    if (/^PRAGMA\s+defer_foreign_keys/i.test(statement)) continue;
    const created = tableName.exec(statement);
    if (created) {
      const name = created[1];
      creates.set(name, statement);
      deps.set(name, new Set([...statement.matchAll(references)].map((m) => m[1]).filter((t) => t !== name)));
      continue;
    }
    const inserted = insertTable.exec(statement);
    if (inserted) {
      const list = rows.get(inserted[1]) ?? [];
      list.push(statement);
      rows.set(inserted[1], list);
      continue;
    }
    other.push(statement);
  }

  // Kahn's algorithm, keeping export order among tables that are ready.
  const order = [];
  const done = new Set();
  const pending = [...creates.keys()];
  let progressed = true;
  while (pending.length > 0 && progressed) {
    progressed = false;
    for (let i = 0; i < pending.length; i += 1) {
      const name = pending[i];
      const ready = [...(deps.get(name) ?? [])].every((d) => done.has(d) || !creates.has(d));
      if (ready) {
        order.push(name);
        done.add(name);
        pending.splice(i, 1);
        progressed = true;
        break;
      }
    }
  }
  const cycles = [...pending];
  order.push(...cycles);

  const orphanRows = [...rows.keys()].filter((t) => !creates.has(t));
  const parts = [
    "PRAGMA defer_foreign_keys=TRUE;",
    ...order.map((t) => creates.get(t)),
    ...[...order, ...orphanRows].flatMap((t) => rows.get(t) ?? []),
    ...other,
  ];
  return { sql: `${parts.join("\n")}\n`, tables: order, cycles };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [input, output] = process.argv.slice(2);
  if (!input || !output) {
    console.error("Usage: node scripts/order-dump.mjs <export.sql> <ordered.sql>");
    process.exit(2);
  }
  const result = orderDump(readFileSync(input, "utf8"));
  writeFileSync(output, result.sql);
  console.log(`Ordered ${result.tables.length} tables.${result.cycles.length ? ` Foreign-key cycle, kept in export order: ${result.cycles.join(", ")}` : ""}`);
}
