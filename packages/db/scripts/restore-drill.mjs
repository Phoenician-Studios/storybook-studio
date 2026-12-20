// Restore drill (SS-35): proves that a D1 export restores into an empty D1.
// CI runs it on every PR (npm run db:restore-drill). Local only: two
// throwaway Miniflare D1s in a temp directory; it never touches a real
// database and needs no Cloudflare account. Synthetic data only.
//
// 1. Apply every migration to D1 "A" and add synthetic rows.
// 2. Export A with `wrangler d1 export` (the same dump format the nightly
//    backup gets from the D1 export API).
// 3. Reorder the dump (scripts/order-dump.mjs) and import it into an empty
//    D1 "B" with `wrangler d1 execute --file`: the restore step of
//    docs/backups.md.
// 4. Check that B has the same schema (tables and indexes), the same row
//    counts and the same migration history as A, and that foreign keys hold.

import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { orderDump } from "./order-dump.mjs";

const packageDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const work = mkdtempSync(path.join(tmpdir(), "restore-drill-"));
const source = path.join(work, "a");
const target = path.join(work, "b");
const dump = path.join(work, "dump.sql");
const ordered = path.join(work, "ordered.sql");
const wranglerBin = path.resolve(packageDir, "..", "..", "node_modules", ".bin", "wrangler");

// Each throwaway D1 gets its own directory and config, so its local state
// (.wrangler/state) lives there. `wrangler d1 export` has no --persist-to.
for (const dir of [source, target]) {
  mkdirSync(dir);
  writeFileSync(
    path.join(dir, "wrangler.json"),
    JSON.stringify({
      name: "restore-drill",
      compatibility_date: "2026-12-01",
      d1_databases: [
        {
          binding: "DB",
          database_name: "restore-drill",
          database_id: "00000000-0000-0000-0000-000000000000",
          migrations_dir: path.join(packageDir, "migrations"),
        },
      ],
    }),
  );
}

function wrangler(dir, args) {
  return execFileSync(wranglerBin, args, {
    cwd: dir,
    encoding: "utf8",
    env: { ...process.env, WRANGLER_SEND_METRICS: "false", WRANGLER_HIDE_BANNER: "true", CI: "true" },
    stdio: ["ignore", "pipe", "pipe"],
  });
}

function query(dir, sql) {
  const out = wrangler(dir, ["d1", "execute", "DB", "--local", "--json", "--command", sql]);
  const parsed = JSON.parse(out);
  return parsed[0]?.results ?? [];
}

function tables(dir) {
  return query(dir, "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%' ORDER BY name").map(
    (r) => r.name,
  );
}

// Every table's row count from one `wrangler d1 execute` (SS-197): each call
// starts a new process and a local D1, about a second each, so one call per
// table made the drill take minutes. One COUNT statement per table, sent
// together (D1 caps UNION ALL terms); Wrangler returns one result per
// statement, in order. Same counts, same table order.
function counts(dir) {
  const names = tables(dir);
  if (names.length === 0) return {};
  const sql = names.map((t) => `SELECT count(*) AS n FROM "${t.replaceAll('"', '""')}"`).join("; ");
  const results = JSON.parse(wrangler(dir, ["d1", "execute", "DB", "--local", "--json", "--command", sql]));
  if (!Array.isArray(results) || results.length !== names.length) {
    throw new Error(`expected ${names.length} count results, got ${Array.isArray(results) ? results.length : typeof results}`);
  }
  return Object.fromEntries(names.map((t, i) => [t, results[i]?.results?.[0]?.n]));
}

function fail(message) {
  console.error(`Restore drill FAILED: ${message}`);
  process.exitCode = 1;
}

try {
  wrangler(source, ["d1", "migrations", "apply", "DB", "--local"]);
  const now = Date.UTC(2026, 0, 1);
  query(
    source,
    [
      `INSERT INTO family (id, created_at, updated_at) VALUES ('drill-fam-1', ${now}, ${now}), ('drill-fam-2', ${now}, ${now})`,
      `INSERT INTO parent_user (id, family_id, name, email, created_at, updated_at) VALUES ('drill-parent-1', 'drill-fam-1', 'Drill Parent', 'drill-parent@example.test', ${now}, ${now})`,
      `INSERT INTO child_profile (id, family_id, nickname, age_band, avatar, pin_hash, created_at, updated_at) VALUES ('drill-child-1', 'drill-fam-1', 'Drill Fox', '5-8', 'fox', 'synthetic-not-a-real-hash', ${now}, ${now})`,
    ].join("; "),
  );

  wrangler(source, ["d1", "export", "DB", "--local", "--output", dump]);
  if (statSync(dump).size === 0) throw new Error("the export is empty");

  // The runbook's restore step: reorder the dump, then import it.
  const result = orderDump(readFileSync(dump, "utf8"));
  writeFileSync(ordered, result.sql);
  wrangler(target, ["d1", "execute", "DB", "--local", "--file", ordered, "--yes"]);

  const before = counts(source);
  const after = counts(target);
  if (JSON.stringify(before) !== JSON.stringify(after)) {
    fail(`row counts differ\n  source: ${JSON.stringify(before)}\n  restored: ${JSON.stringify(after)}`);
  }
  if (before.family !== 2 || before.parent_user !== 1 || before.child_profile !== 1) fail("the synthetic rows weren't written to the source");
  if (!before.d1_migrations) fail("the source has no migration history");
  const schemaSql = "SELECT type, name, sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%' ORDER BY type, name";
  if (JSON.stringify(query(source, schemaSql)) !== JSON.stringify(query(target, schemaSql))) fail("the restored schema differs from the source");
  const violations = query(target, "PRAGMA foreign_key_check");
  if (violations.length > 0) fail(`foreign key violations after restore: ${JSON.stringify(violations)}`);
  if (process.exitCode !== 1) {
    console.log(`Restore drill passed: ${Object.keys(after).length} tables, row counts match, ${after.d1_migrations} migrations recorded.`);
  }
} catch (error) {
  fail(error instanceof Error ? error.message : String(error));
  if (error && typeof error === "object" && "stderr" in error) console.error(String(error.stderr));
} finally {
  if (!process.env.KEEP_DRILL) rmSync(work, { recursive: true, force: true });
  else console.log(`kept ${work}`);
}
