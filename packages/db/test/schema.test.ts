import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { getTableColumns, getTableName } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import * as schema from "../src/schema";
import { legalHoldReasonCodes as policyReasonCodes, legalHoldStaffClearReasons } from "@storybook-studio/policy";
import { childProfile } from "../src/schema";
import { columnsOf, count, foreignKeysOf, migrate, migratedDb, now, seedFamily } from "./helpers";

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
  "page_version",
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
  "account_deletion",
  "data_export",
  "book_pdf",
  "share_link",
  "share_link_view",
  "ai_quota_window",
  "voice_quota_window",
  "ai_use_log",
  "ai_version",
  "magic_polish_request",
  "suggestion",
  "book_turn",
  "retention_warning",
  "legal_hold",
  "legal_hold_event",
  "staff_user",
  "staff_auth_session",
  "staff_auth_account",
  "staff_auth_verification",
  "staff_two_factor",
  "staff_enrollment",
  "staff_auth_event",
  "book_room_deletion",
  "email_contact",
  "character",
  "paper_drawing",
  "staff_view_session",
  "staff_view_page",
  "waitlist_entry",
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

  // SS-171: staff accounts are kept apart from families in both directions.
  it("staff tables reference only staff tables, and no other table references them", () => {
    const db = migratedDb();
    const staffTables = coreTables.filter((t) => t.startsWith("staff_"));
    for (const table of staffTables) {
      for (const fk of foreignKeysOf(db, table)) expect(staffTables, `${table}.${fk.from}`).toContain(fk.table);
    }
    for (const table of coreTables.filter((t) => !t.startsWith("staff_"))) {
      for (const fk of foreignKeysOf(db, table)) expect(fk.table.startsWith("staff_"), `${table}.${fk.from}`).toBe(false);
    }
    expect(columnsOf(db, "staff_auth_event")).not.toContain("ip_address");
  });

  it("staff accounts take only the admin role and a lowercase handle; image always empty", () => {
    const db = migratedDb();
    const insert = (handle: string, role: string, image: string | null) =>
      db
        .prepare("INSERT INTO staff_user (id, handle, name, email, email_verified, image, role, two_factor_enabled, created_at, updated_at) VALUES (?, ?, ?, ?, 1, ?, ?, 0, ?, ?)")
        .run(crypto.randomUUID(), handle, handle, `${crypto.randomUUID()}@example.test`, image, role, now, now);
    expect(() => insert("staff-ok", "admin", null)).not.toThrow();
    expect(() => insert("staff-mod", "moderator", null)).toThrow(/CHECK/);
    expect(() => insert("Staff-Upper", "admin", null)).toThrow(/CHECK/);
    expect(() => insert("staff-img", "admin", "https://example.test/a.png")).toThrow(/CHECK/);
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

describe("waitlist_entry (SS-45)", () => {
  it("holds a grown-up's email, the attestation time and the opt-in state: nothing about a child, no name, no IP address", () => {
    const db = migratedDb();
    expect(columnsOf(db, "waitlist_entry").sort()).toEqual(
      [
        "id",
        "email",
        "adult_attested_at",
        "created_at",
        "confirmed_at",
        "confirm_token_hash",
        "confirm_expires_at",
        "leave_token_hash",
        "emails_sent",
        "email_window_started_at",
      ].sort(),
    );
  });

  it("takes one row per lowercased address, and no row without the attestation time", () => {
    const db = migratedDb();
    const insert = db.prepare("INSERT INTO waitlist_entry (id, email, adult_attested_at, created_at, email_window_started_at) VALUES (?, ?, ?, ?, ?)");
    insert.run("w1", "grown-up@example.test", now, now, now);
    expect(() => insert.run("w2", "grown-up@example.test", now, now, now)).toThrow(/UNIQUE/);
    expect(() => insert.run("w3", "Grown-Up2@example.test", now, now, now)).toThrow(/CHECK/);
    expect(() => insert.run("w4", "grown-up4@example.test", null, now, now)).toThrow(/NOT NULL/);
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

describe("ai_version (SS-86)", () => {
  function setup() {
    const db = migratedDb();
    const ids = seedFamily(db, "v");
    const file = db.prepare("INSERT INTO asset (id, family_id, book_id, kind, status, r2_key, content_type, created_at) VALUES (?, ?, ?, 'drawing', 'ready', ?, 'image/png', ?)");
    file.run("v-orig", ids.family, ids.book, "media/v-orig", now);
    file.run("v-ai1", ids.family, ids.book, "media/v-ai1", now);
    file.run("v-ai2", ids.family, ids.book, "media/v-ai2", now);
    db.prepare("INSERT INTO page (id, book_id, position, drawing_asset_id, created_at, updated_at) VALUES ('v-page', ?, 0, 'v-orig', ?, ?)").run(ids.book, now, now);
    const insert = db.prepare(
      "INSERT INTO ai_version (id, family_id, book_id, page_id, slot, asset_id, source_asset_id, feature, provider, model, generated_at, chosen_at, idle_since, created_at) VALUES (?, ?, ?, 'v-page', ?, ?, 'v-orig', ?, 'synthetic', 'synthetic-model', ?, ?, ?, ?)",
    );
    return { db, ids, insert };
  }

  it("holds the AI file, the original it came from, provenance and the choice, never a prompt", () => {
    const { db } = setup();
    expect(columnsOf(db, "ai_version").sort()).toEqual(
      ["id", "family_id", "book_id", "page_id", "slot", "asset_id", "source_asset_id", "feature", "provider", "model", "generated_at", "chosen_at", "idle_since", "created_at"].sort(),
    );
  });

  it("takes only known slots and features, at most one chosen per page slot, and never its own original", () => {
    const { db, ids, insert } = setup();
    insert.run("ok1", ids.family, ids.book, "drawing", "v-ai1", "magic_polish", now, now, now, now);
    expect(() => insert.run("two-chosen", ids.family, ids.book, "drawing", "v-ai2", "magic_polish", now, now, now, now)).toThrow(/UNIQUE/);
    insert.run("ok2", ids.family, ids.book, "drawing", "v-ai2", "magic_polish", now, null, now, now);
    expect(() => insert.run("bad-slot", ids.family, ids.book, "text", "v-ai2", "magic_polish", now, null, now, now)).toThrow(/CHECK|UNIQUE/);
    expect(() => insert.run("bad-feature", ids.family, ids.book, "drawing", "v-ai2", "story_coach", now, null, now, now)).toThrow(/CHECK|UNIQUE/);
    expect(() =>
      db
        .prepare("INSERT INTO ai_version (id, family_id, book_id, page_id, slot, asset_id, source_asset_id, feature, provider, model, generated_at, idle_since, created_at) VALUES ('self', ?, ?, 'v-page', 'drawing', 'v-orig', 'v-orig', 'magic_polish', 'p', 'm', ?, ?, ?)")
        .run(ids.family, ids.book, now, now, now),
    ).toThrow(/CHECK|UNIQUE/);
  });

  it("keeps the row (for the nightly rule) when the page or original goes, and deletes it with its own file", () => {
    const { db, ids, insert } = setup();
    insert.run("v1", ids.family, ids.book, "drawing", "v-ai1", "magic_polish", now, null, now, now);
    db.prepare("DELETE FROM asset WHERE id = 'v-orig'").run();
    expect(db.prepare("SELECT source_asset_id AS s FROM ai_version WHERE id = 'v1'").get()).toEqual({ s: null });
    db.prepare("DELETE FROM page WHERE id = 'v-page'").run();
    expect(db.prepare("SELECT page_id AS p FROM ai_version WHERE id = 'v1'").get()).toEqual({ p: null });
    db.prepare("DELETE FROM asset WHERE id = 'v-ai1'").run();
    expect(db.prepare("SELECT count(*) AS n FROM ai_version").get()).toEqual({ n: 0 });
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

  it("deleting a book queues its live editing room for the wipe, and a page deleted on its own queues just that page (SS-121)", () => {
    const db = migratedDb();
    const ids = seedFamily(db, "a");
    seedBookContent(db, ids);
    db.prepare("INSERT INTO page (id, book_id, position, created_at, updated_at) VALUES ('p2', ?, 1, ?, ?)").run(ids.book, now, now);
    db.prepare("DELETE FROM page WHERE id = 'p2'").run();
    db.prepare("DELETE FROM book WHERE id = ?").run(ids.book);
    const rows = db.prepare("SELECT book_id, page_id, family_id, queued_at FROM book_room_deletion ORDER BY page_id").all() as Record<string, unknown>[];
    // The cascade's page p1 adds no row: the book's row wipes the whole room.
    expect(rows.map((r) => [r.book_id, r.page_id, r.family_id])).toEqual([
      [ids.book, null, ids.family],
      [ids.book, "p2", ids.family],
    ]);
    for (const r of rows) expect(Number(r.queued_at)).toBeGreaterThan(0);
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

describe("legal_hold (SS-167)", () => {
  it("uses the policy's reason codes and clear reasons", () => {
    expect([...schema.legalHoldReasonCodes]).toEqual([...policyReasonCodes]);
    expect(schema.legalHoldClearReasons.filter((r) => r !== "expired")).toEqual([...legalHoldStaffClearReasons]);
  });

  it("holds codes, staff IDs and dates only, no free text", () => {
    const db = migratedDb();
    expect(columnsOf(db, "legal_hold").sort()).toEqual(
      ["id", "family_id", "reason_code", "set_by", "set_at", "expires_at", "cleared_at", "cleared_by", "clear_reason"].sort(),
    );
    expect(columnsOf(db, "legal_hold_event").sort()).toEqual(
      [
        "id",
        "legal_hold_id",
        "family_id",
        "occurred_at",
        "kind",
        "actor_type",
        "actor_id",
        "reason_code",
        "expires_at",
        "previous_expires_at",
        "family_held_before",
        "family_held_after",
        "clear_reason",
      ].sort(),
    );
  });

  it("rejects an unknown reason code, a hold that expires before it starts, a half-cleared hold and a second active hold per code", () => {
    const db = migratedDb();
    const a = seedFamily(db, "a");
    const insert = db.prepare(
      "INSERT INTO legal_hold (id, family_id, reason_code, set_by, set_at, expires_at, cleared_at, cleared_by, clear_reason) VALUES (?, ?, ?, 'staff-1', ?, ?, ?, ?, ?)",
    );
    expect(() => insert.run("h0", a.family, "because", now, now + 1, null, null, null)).toThrow(/CHECK/);
    expect(() => insert.run("h0", a.family, "litigation", now, now, null, null, null)).toThrow(/CHECK/);
    expect(() => insert.run("h0", a.family, "litigation", now, now + 1, now, null, null)).toThrow(/CHECK/);
    insert.run("h1", a.family, "litigation", now, now + 1, null, null, null);
    expect(() => insert.run("h2", a.family, "litigation", now, now + 1, null, null, null)).toThrow(/UNIQUE/);
    insert.run("h3", a.family, "ncmec_report", now, now + 1, null, null, null);
    // A cleared hold doesn't block a new one with the same code.
    insert.run("h4", a.family, "abuse_investigation", now, now + 1, now, "staff-1", "matter_closed");
    insert.run("h5", a.family, "abuse_investigation", now, now + 1, null, null, null);
  });

  it("keeps the hold record and its events when the family row goes, and deletes events with their hold", () => {
    const db = migratedDb();
    const a = seedFamily(db, "a");
    db.prepare(
      "INSERT INTO legal_hold (id, family_id, reason_code, set_by, set_at, expires_at, cleared_at, cleared_by, clear_reason) VALUES ('h1', ?, 'litigation', 'staff-1', ?, ?, ?, 'staff-1', 'matter_closed')",
    ).run(a.family, now, now + 1, now);
    db.prepare(
      "INSERT INTO legal_hold_event (id, legal_hold_id, family_id, occurred_at, kind, actor_type, actor_id, reason_code, expires_at, family_held_before, family_held_after) VALUES ('e1', 'h1', ?, ?, 'set', 'staff', 'staff-1', 'litigation', ?, 0, 1)",
    ).run(a.family, now, now + 1);
    db.prepare("DELETE FROM family WHERE id = ?").run(a.family);
    expect(db.prepare("SELECT family_id FROM legal_hold WHERE id = 'h1'").get()?.family_id).toBeNull();
    expect(db.prepare("SELECT family_id FROM legal_hold_event WHERE id = 'e1'").get()?.family_id).toBeNull();
    db.prepare("DELETE FROM legal_hold WHERE id = 'h1'").run();
    expect(count(db, "legal_hold_event")).toBe(0);
  });
});

describe("migration 0045 (page pictures, SS-237)", () => {
  it("rebuilds its four tables without losing a row, and copies every request as Magic Polish", () => {
    const db = new DatabaseSync(":memory:");
    db.exec("PRAGMA foreign_keys = ON;");
    migrate(db, { before: "0045" });
    const ids = seedFamily(db, "mig");
    db.prepare("INSERT INTO asset (id, family_id, book_id, kind, status, r2_key, content_type, created_at) VALUES ('drawn', ?1, ?2, 'drawing', 'ready', 'media/a', 'image/png', 1), ('polished', ?1, ?2, 'drawing', 'ready', 'media/b', 'image/jpeg', 1)").run(ids.family, ids.book);
    db.prepare("INSERT INTO page (id, book_id, position, drawing_asset_id, created_at, updated_at) VALUES ('p1', ?, 0, 'drawn', 1, 1)").run(ids.book);
    db.prepare("INSERT INTO ai_use_log (id, family_id, book_id, page_id, actor_type, feature, provider, model, occurred_at) VALUES ('u1', ?, ?, 'p1', 'parent', 'magic_polish', 'x', 'y', 1)").run(ids.family, ids.book);
    db.prepare("INSERT INTO moderation_flag (id, family_id, book_id, page_id, source, category, ai_feature, created_at) VALUES ('f1', ?, ?, 'p1', 'ai_output', 'violence', 'magic_polish', 1)").run(ids.family, ids.book);
    db.prepare(
      "INSERT INTO ai_version (id, family_id, book_id, page_id, slot, asset_id, source_asset_id, feature, provider, model, generated_at, chosen_at, idle_since, created_at) VALUES ('v1', ?, ?, 'p1', 'drawing', 'polished', 'drawn', 'magic_polish', 'x', 'y', 1, 2, 1, 1)",
    ).run(ids.family, ids.book);
    db.prepare(
      "INSERT INTO magic_polish_request (id, family_id, book_id, page_id, source_asset_id, requested_by_parent_user_id, style, status, attempts, versions_saved, created_at, updated_at) VALUES ('r1', ?, ?, 'p1', 'drawn', ?, 'balanced', 'queued', 1, 2, 3, 4)",
    ).run(ids.family, ids.book, ids.parent);
    const revision = () => Number(db.prepare("SELECT content_revision AS n FROM book WHERE id = ?").get(ids.book)?.n);
    const before = revision();

    migrate(db, { from: "0045", before: "0046" });

    expect(db.prepare("SELECT feature, source_asset_id, style, status, attempts, versions_saved, created_at, updated_at FROM magic_polish_request").all().map((r) => ({ ...r }))).toEqual([
      { feature: "magic_polish", source_asset_id: "drawn", style: "balanced", status: "queued", attempts: 1, versions_saved: 2, created_at: 3, updated_at: 4 },
    ]);
    expect({ ...db.prepare("SELECT page_id, asset_id, source_asset_id, chosen_at FROM ai_version").get() }).toEqual({ page_id: "p1", asset_id: "polished", source_asset_id: "drawn", chosen_at: 2 });
    for (const table of ["ai_use_log", "moderation_flag", "page", "book"]) expect(count(db, table), table).toBe(1);
    expect(count(db, "asset")).toBe(2);
    // Moving the rows is not a change to the book, and the triggers are back for the next one.
    expect(revision()).toBe(before);
    db.exec("UPDATE ai_version SET chosen_at = NULL");
    expect(revision()).toBe(before + 1);
    // Every trigger there was before is still there.
    const triggers = (d: DatabaseSync) => d.prepare("SELECT name FROM sqlite_master WHERE type = 'trigger' ORDER BY name").all().map((r) => r.name);
    const old = new DatabaseSync(":memory:");
    migrate(old, { before: "0045" });
    expect(triggers(db)).toEqual(triggers(old));
  });

  it("Magic Polish still needs a drawing", () => {
    const db = migratedDb();
    const ids = seedFamily(db, "src");
    db.prepare("INSERT INTO page (id, book_id, position, created_at, updated_at) VALUES ('p1', ?, 0, 1, 1)").run(ids.book);
    const add = (id: string, feature: string) =>
      db
        .prepare("INSERT INTO magic_polish_request (id, family_id, book_id, page_id, feature, requested_by_parent_user_id, style, status, created_at, updated_at) VALUES (?, ?, ?, 'p1', ?, ?, 'storybook', 'done', 1, 1)")
        .run(id, ids.family, ids.book, feature, ids.parent);
    expect(() => add("a", "magic_polish")).toThrow(/source_check/);
    add("b", "page_picture");
  });
});

describe("migration 0047 (undoing AI words, SS-248)", () => {
  it("marks pages and versions that already hold drafted words, by the kind of draft, and no others", () => {
    const db = new DatabaseSync(":memory:");
    db.exec("PRAGMA foreign_keys = ON;");
    migrate(db, { before: "0047" });
    const ids = seedFamily(db, "mig");
    const day = 86_400_000;
    for (const [i, id] of ["story", "added", "skipped", "own"].entries()) {
      db.prepare("INSERT INTO page (id, book_id, position, text, created_at, updated_at) VALUES (?, ?, ?, 'Olo flew.', 1, 1)").run(id, ids.book, i);
    }
    const log = db.prepare("INSERT INTO ai_use_log (id, family_id, book_id, page_id, actor_type, feature, provider, model, occurred_at) VALUES (?, ?, ?, ?, 'parent', ?, 'x', 'y', ?)");
    log.run("u1", ids.family, ids.book, "story", "draft_kept", 5 * day);
    log.run("u2", ids.family, ids.book, "added", "page_draft", 5 * day - 10);
    log.run("u3", ids.family, ids.book, "added", "draft_kept", 5 * day);
    log.run("u4", ids.family, ids.book, "skipped", "page_draft", 5 * day);
    const version = db.prepare("INSERT INTO page_version (id, family_id, book_id, page_id, reason, text, layout, saved_at) VALUES (?, ?, ?, 'story', 'edit', 'Olo.', 'picture_top', ?)");
    version.run("before", ids.family, ids.book, 4 * day);
    version.run("after", ids.family, ids.book, 6 * day);

    migrate(db, { from: "0047", before: "0048" });

    const kinds = (table: string) => Object.fromEntries(db.prepare(`SELECT id, words_draft AS k FROM ${table}`).all().map((r) => [r.id, r.k]));
    expect(kinds("page")).toEqual({ story: "story", added: "page", skipped: null, own: null });
    expect(kinds("page_version")).toEqual({ before: null, after: "story" });

    // From here on, only a page gaining or losing the label changes what the book prints.
    const bookRow = () => ({ ...db.prepare("SELECT status, content_revision AS revision FROM book WHERE id = ?").get(ids.book) });
    const label = (id: string, kind: string | null) => db.prepare("UPDATE page SET words_draft = ? WHERE id = ?").run(kind, id);
    db.prepare("UPDATE book SET status = 'approved', content_revision = 7 WHERE id = ?").run(ids.book);
    label("story", "page");
    label("own", null);
    expect(bookRow()).toEqual({ status: "approved", revision: 7 });
    label("own", "story");
    expect(bookRow()).toEqual({ status: "review", revision: 8 });
    label("own", null);
    expect(bookRow()).toEqual({ status: "review", revision: 9 });
  });
});
