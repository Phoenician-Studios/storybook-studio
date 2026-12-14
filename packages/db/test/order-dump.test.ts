import { describe, expect, it } from "vitest";
import { orderDump, splitStatements } from "../scripts/order-dump.mjs";

// The restore helper (SS-35, docs/backups.md). Synthetic SQL only.

const exportSql = `PRAGMA defer_foreign_keys=TRUE;
CREATE TABLE \`child_profile\` (
  \`id\` text PRIMARY KEY NOT NULL,
  \`family_id\` text NOT NULL,
  FOREIGN KEY (\`family_id\`) REFERENCES \`family\`(\`id\`)
);
INSERT INTO "child_profile" ("id","family_id") VALUES('c1','f1');
CREATE TABLE \`family\` (\`id\` text PRIMARY KEY NOT NULL);
INSERT INTO "family" ("id") VALUES('f1');
INSERT INTO "family" ("id") VALUES('it''s; tricky');
CREATE INDEX \`child_family_idx\` ON \`child_profile\` (\`family_id\`);
`;

describe("splitStatements", () => {
  it("splits on semicolons outside quotes", () => {
    const parts = splitStatements(exportSql);
    expect(parts).toHaveLength(7);
    expect(parts[5]).toBe(`INSERT INTO "family" ("id") VALUES('it''s; tricky');`);
  });
});

describe("orderDump", () => {
  it("creates every table first, then rows parents-first, then indexes", () => {
    const { sql, tables, cycles } = orderDump(exportSql);
    expect(tables).toEqual(["family", "child_profile"]);
    expect(cycles).toEqual([]);
    const lines = splitStatements(sql);
    expect(lines[0]).toBe("PRAGMA defer_foreign_keys=TRUE;");
    expect(lines[1]).toMatch(/^CREATE TABLE `family`/);
    expect(lines[2]).toMatch(/^CREATE TABLE `child_profile`/);
    expect(lines.slice(3, 6)).toEqual([
      `INSERT INTO "family" ("id") VALUES('f1');`,
      `INSERT INTO "family" ("id") VALUES('it''s; tricky');`,
      `INSERT INTO "child_profile" ("id","family_id") VALUES('c1','f1');`,
    ]);
    expect(lines[6]).toMatch(/^CREATE INDEX/);
  });

  it("keeps tables in a foreign-key cycle, in export order", () => {
    const cyclic = "CREATE TABLE a (id text, b_id text REFERENCES b(id));\nCREATE TABLE b (id text, a_id text REFERENCES a(id));\n";
    expect(orderDump(cyclic).cycles).toEqual(["a", "b"]);
  });
});
