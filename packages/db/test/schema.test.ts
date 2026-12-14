import { readFileSync } from "node:fs";
import { getTableColumns, getTableName } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import * as schema from "../src/schema";
import { childProfile } from "../src/schema";
import { columnsOf, count, foreignKeysOf, migratedDb, now, seedFamily } from "./helpers";

const coreTables = [
  "family",
  "parent_user",
  "child_profile",
  "address",
  "book",
  "contributor",
  "story_plan",
  "page",
  "cover",
  "theme",
  "version",
  "asset",
  "orders",
  "order_item",
  "print_job",
  "moderation_flag",
  "consent_record",
  "audit_log",
  "auth_session",
  "auth_account",
  "auth_verification",
  "child_session",
  "child_sign_in_attempt",
  "grown_up_unlock",
  "grown_up_attempt",
  "media_deletion",
  "withdrawal_deletion",
  "ai_quota_window",
  "ai_use_log",
  "retention_warning",
];

describe("migrations", () => {
  it("create every core table from the product plan", () => {
    const db = migratedDb();
    const tables = db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'")
      .all()
      .map((row) => String(row.name));
    expect(tables.sort()).toEqual([...coreTables].sort());
  });

  it("match the Drizzle schema column for column", () => {
    const db = migratedDb();
    const tables = Object.values(schema).filter(
      (value): value is typeof childProfile =>
        typeof value === "object" && value !== null && Symbol.for("drizzle:IsDrizzleTable") in value,
    );
    expect(tables.map((t) => getTableName(t)).sort()).toEqual([...coreTables].sort());
    for (const table of tables) {
      const expected = Object.values(getTableColumns(table)).map((c) => c.name);
      expect(columnsOf(db, getTableName(table)).sort(), getTableName(table)).toEqual(expected.sort());
    }
  });
});

describe("data minimization", () => {
  it("child_profile holds only nickname, age band, avatar and PIN hash, plus the parent's AI level (and keys and timestamps)", () => {
    const db = migratedDb();
    // ai_level (SS-63) is the parent's setting, not data about the child.
    expect(columnsOf(db, "child_profile").sort()).toEqual(
      ["id", "family_id", "nickname", "age_band", "avatar", "pin_hash", "ai_level", "created_at", "updated_at"].sort(),
    );
  });

  it("ai_level is off unless the parent sets it, and only off, light or full", () => {
    const db = migratedDb();
    const ids = seedFamily(db, "a");
    db.prepare(
      "INSERT INTO child_profile (id, family_id, nickname, age_band, avatar, pin_hash, created_at, updated_at) VALUES ('c-default', ?, 'Kid D', '5-8', 'avatar-owl', 'hash:x', ?, ?)",
    ).run(ids.family, now, now);
    expect(db.prepare("SELECT ai_level FROM child_profile WHERE id = 'c-default'").get()).toEqual({ ai_level: "off" });
    const insert = db.prepare(
      "INSERT INTO child_profile (id, family_id, nickname, age_band, avatar, pin_hash, ai_level, created_at, updated_at) VALUES (?, ?, 'Kid L', '9-12', 'avatar-owl', 'hash:x', ?, ?, ?)",
    );
    for (const level of ["off", "light", "full"]) insert.run(`c-${level}`, ids.family, level, now, now);
    expect(() => insert.run("c-bad", ids.family, "max", now, now)).toThrow(/CHECK constraint failed/);
  });

  it("adding ai_level kept the child rows and everything that points at them (no table rebuild)", () => {
    const sql = readFileSync(new URL("../migrations/0003_add_child_ai_level.sql", import.meta.url), "utf8");
    expect(sql).not.toMatch(/DROP TABLE/i);
  });

  it("addresses belong to the family and never reference a child", () => {
    const db = migratedDb();
    const fks = foreignKeysOf(db, "address");
    expect(fks.map((fk) => fk.table)).not.toContain("child_profile");
    expect(fks).toContainEqual({ from: "family_id", table: "family" });
    expect(columnsOf(db, "address").some((c) => c.includes("child"))).toBe(false);
  });

  it("orders never reference a child (only the parent is charged)", () => {
    const db = migratedDb();
    for (const table of ["orders", "order_item", "print_job"]) {
      expect(foreignKeysOf(db, table).map((fk) => fk.table)).not.toContain("child_profile");
    }
  });

  it("rejects an age band outside 5-8 and 9-12", () => {
    const db = migratedDb();
    const ids = seedFamily(db, "a");
    expect(() =>
      db
        .prepare(
          "INSERT INTO child_profile (id, family_id, nickname, age_band, avatar, pin_hash, created_at, updated_at) VALUES ('c2', ?, 'Kid B', '13-15', 'avatar-owl', 'hash:x', ?, ?)",
        )
        .run(ids.family, now, now),
    ).toThrow(/CHECK constraint failed/);
  });

  it("rejects an empty or over-long nickname", () => {
    const db = migratedDb();
    const ids = seedFamily(db, "a");
    const insert = db.prepare(
      "INSERT INTO child_profile (id, family_id, nickname, age_band, avatar, pin_hash, created_at, updated_at) VALUES (?, ?, ?, '9-12', 'avatar-owl', 'hash:x', ?, ?)",
    );
    expect(() => insert.run("c2", ids.family, "", now, now)).toThrow(/CHECK constraint failed/);
    expect(() => insert.run("c3", ids.family, "x".repeat(31), now, now)).toThrow(/CHECK constraint failed/);
  });
});

describe("ai_use_log (SS-82)", () => {
  it("holds the feature, page, model, time and who made the call, never content", () => {
    const db = migratedDb();
    expect(columnsOf(db, "ai_use_log").sort()).toEqual(
      ["id", "family_id", "book_id", "page_id", "actor_type", "child_profile_id", "feature", "provider", "model", "occurred_at"].sort(),
    );
  });

  it("takes only known features, and a child row always names the child", () => {
    const db = migratedDb();
    const ids = seedFamily(db, "u");
    db.prepare("INSERT INTO page (id, book_id, position, created_at, updated_at) VALUES ('u-page', ?, 0, ?, ?)").run(ids.book, now, now);
    const insert = db.prepare(
      "INSERT INTO ai_use_log (id, family_id, book_id, page_id, actor_type, child_profile_id, feature, provider, model, occurred_at) VALUES (?, ?, ?, 'u-page', ?, ?, ?, 'anthropic', 'synthetic-model', ?)",
    );
    insert.run("ok-child", ids.family, ids.book, "child", ids.child, "story_coach", now);
    insert.run("ok-parent", ids.family, ids.book, "parent", null, "magic_polish", now);
    expect(() => insert.run("bad-feature", ids.family, ids.book, "child", ids.child, "write_my_book", now)).toThrow(/CHECK/);
    expect(() => insert.run("bad-child", ids.family, ids.book, "child", null, "story_coach", now)).toThrow(/CHECK/);
    expect(() => insert.run("bad-parent", ids.family, ids.book, "parent", ids.child, "story_coach", now)).toThrow(/CHECK/);
    // Deleting the page takes its log rows (the log is kept with the book, deleted with it).
    db.prepare("DELETE FROM page WHERE id = 'u-page'").run();
    expect(db.prepare("SELECT count(*) AS n FROM ai_use_log").get()).toEqual({ n: 0 });
  });
});

describe("constraints", () => {
  it("a contributor is exactly one of a parent user or a child", () => {
    const db = migratedDb();
    const ids = seedFamily(db, "a");
    const insert = db.prepare(
      "INSERT INTO contributor (id, book_id, parent_user_id, child_profile_id, role, created_at) VALUES (?, ?, ?, ?, 'writer', ?)",
    );
    expect(() => insert.run("k1", ids.book, null, null, now)).toThrow(/CHECK constraint failed/);
    expect(() => insert.run("k2", ids.book, ids.parent, ids.child, now)).toThrow(/CHECK constraint failed/);
    insert.run("k3", ids.book, null, ids.child, now);
    insert.run("k4", ids.book, ids.parent, null, now);
    expect(() => insert.run("k5", ids.book, null, ids.child, now)).toThrow(/UNIQUE constraint failed/);
  });

  it("consent records take one purpose each from the allowed list", () => {
    const db = migratedDb();
    const ids = seedFamily(db, "a");
    const insert = db.prepare(
      "INSERT INTO consent_record (id, family_id, parent_user_id, purpose, action, method, notice_version, recorded_at) VALUES (?, ?, ?, ?, 'granted', 'card_check', 'v1', ?)",
    );
    insert.run("r1", ids.family, ids.parent, "vpc", now);
    insert.run("r2", ids.family, ids.parent, "narration", now);
    expect(() => insert.run("r3", ids.family, ids.parent, "vpc,narration", now)).toThrow(
      /CHECK constraint failed/,
    );
  });

  it("a VPC grant always records how the parent was verified (SS-61)", () => {
    const db = migratedDb();
    const ids = seedFamily(db, "a");
    const insert = db.prepare(
      "INSERT INTO consent_record (id, family_id, parent_user_id, purpose, action, method, notice_version, recorded_at) VALUES (?, ?, ?, ?, ?, ?, 'v1', ?)",
    );
    expect(() => insert.run("r1", ids.family, ids.parent, "vpc", "granted", null, now)).toThrow(/CHECK constraint failed/);
    expect(() => insert.run("r2", ids.family, ids.parent, "vpc", "granted", "made_up", now)).toThrow(/CHECK constraint failed/);
    insert.run("r3", ids.family, ids.parent, "vpc", "granted", "card_check", now);
    insert.run("r4", ids.family, ids.parent, "vpc", "revoked", null, now);
    insert.run("r5", ids.family, ids.parent, "narration", "granted", null, now);
  });

  it("page positions are unique within a book", () => {
    const db = migratedDb();
    const ids = seedFamily(db, "a");
    const insert = db.prepare(
      "INSERT INTO page (id, book_id, position, created_at, updated_at) VALUES (?, ?, 1, ?, ?)",
    );
    insert.run("p1", ids.book, now, now);
    expect(() => insert.run("p2", ids.book, now, now)).toThrow(/UNIQUE constraint failed/);
  });

  it("foreign keys are enforced", () => {
    const db = migratedDb();
    expect(() =>
      db
        .prepare(
          "INSERT INTO book (id, family_id, mode, last_edited_at, created_at, updated_at) VALUES ('b', 'missing', 'kid', ?, ?, ?)",
        )
        .run(now, now, now),
    ).toThrow(/FOREIGN KEY constraint failed/);
  });
});

describe("deletion", () => {
  function seedBookContent(db: ReturnType<typeof migratedDb>, ids: ReturnType<typeof seedFamily>) {
    db.prepare(
      "INSERT INTO asset (id, family_id, book_id, kind, r2_key, content_type, created_at) VALUES ('narr', ?, ?, 'narration', 'k/narr', 'audio/webm', ?)",
    ).run(ids.family, ids.book, now);
    db.prepare(
      "INSERT INTO page (id, book_id, position, narration_asset_id, created_at, updated_at) VALUES ('p1', ?, 0, 'narr', ?, ?)",
    ).run(ids.book, now, now);
  }

  it("deleting a book deletes its pages and its narration", () => {
    const db = migratedDb();
    const ids = seedFamily(db, "a");
    seedBookContent(db, ids);
    db.prepare("DELETE FROM book WHERE id = ?").run(ids.book);
    expect(count(db, "page")).toBe(0);
    expect(count(db, "asset")).toBe(0);
  });

  it("deleting a family deletes its children, books, addresses and consent records, and nothing of another family", () => {
    const db = migratedDb();
    const a = seedFamily(db, "a");
    const b = seedFamily(db, "b");
    seedBookContent(db, a);
    db.prepare(
      "INSERT INTO address (id, family_id, recipient_name, line1, city, region, postal_code, created_at, updated_at) VALUES ('addr', ?, 'Test Parent', '1 Test St', 'Testville', 'TX', '00000', ?, ?)",
    ).run(a.family, now, now);
    db.prepare(
      "INSERT INTO consent_record (id, family_id, parent_user_id, child_profile_id, purpose, action, method, notice_version, recorded_at) VALUES ('r1', ?, ?, ?, 'vpc', 'granted', 'card_check', 'v1', ?)",
    ).run(a.family, a.parent, a.child, now);
    db.prepare(
      "INSERT INTO audit_log (id, occurred_at, family_id, actor_type, actor_id, action, resource_type) VALUES ('l1', ?, ?, 'parent', ?, 'book.create', 'book')",
    ).run(now, a.family, a.parent);

    db.prepare("DELETE FROM family WHERE id = ?").run(a.family);

    for (const table of ["parent_user", "child_profile", "book"]) {
      expect(count(db, table), table).toBe(1); // family b's row only
    }
    for (const table of ["address", "consent_record", "page", "asset"]) {
      expect(count(db, table), table).toBe(0);
    }
    expect(db.prepare("SELECT id FROM child_profile").get()?.id).toBe(b.child);
    const log = db.prepare("SELECT family_id FROM audit_log WHERE id = 'l1'").get();
    expect(log?.family_id).toBeNull();
  });
});
