import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { getPlatformProxy } from "wrangler";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { retentionJob } from "../messages";
import type { Env, MediaR2Binding } from "../runtime";
import { memoryLogger, retentionBody } from "../../test/helpers";
import { contactDeleterFor } from "../email";
import type { EmailSender, OutgoingEmail } from "@storybook-studio/db/access";
import {
  accountDeletionsRule,
  aiQuotaWindowsRule,
  bookRoomsRule,
  closedAccountsRule,
  createEmailContactsRule,
  createRetentionHandler,
  createRetentionWarningEmailRule,
  deletionWindowRule,
  retentionRules,
  retentionWarningsRule,
  signInRecordsRule,
  staffAuthRecordsRule,
  waitlistRule,
  untouchedDraftsRule,
  createWithdrawalReminderRule,
  dataExportsRule,
  deletedMediaRule,
  handleRetention,
  legalHoldExpiryRule,
  printFilesRule,
  RetentionRuleFailedError,
  retentionActor,
  withdrawalDeletionRule,
} from "./retention";

// Authorization test for the nightly retention sweep (SS-66), on a local D1
// and a local R2 from this Worker's wrangler.jsonc (Miniflare, in memory).
// The sweep acts as the retention system actor; the policy allows it
// `media.purge` (the media deletion queue) and denies it every family action
// (packages/policy: the `retention` column of the exhaustive matrix).
// Allowed: queued objects are deleted from R2 and the queue. Denied: the same
// rule run as another job is refused and deletes nothing. Cross-family cases
// don't apply to the queue (it holds R2 keys only, no family); the policy
// denies this actor every family-scoped action. Synthetic data only.

const here = path.dirname(fileURLToPath(import.meta.url));
const workerRoot = path.resolve(here, "..", "..");
const migrationsDir = path.resolve(workerRoot, "..", "..", "packages", "db", "migrations");

interface D1Like {
  prepare(sql: string): { bind(...values: unknown[]): { run(): Promise<unknown>; all(): Promise<{ results: unknown[] }> }; run(): Promise<unknown> };
}

let db: D1Like;
let media: MediaR2Binding;
let dispose: () => Promise<void>;

const job = retentionJob.parse(retentionBody());
const objectKey = (n: number) => `media/00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

function env(): Env {
  const unused = () => Promise.reject(new Error("unused"));
  return {
    APP_ENV: "local",
    RETENTION_QUEUE: { send: () => Promise.resolve() },
    DB: db,
    BACKUPS: { put: unused, list: unused, delete: unused },
    MEDIA: media,
    BOOK_ROOM: rooms.namespace,
  };
}

const plunkKey = "sk_plunk_synthetictestkey0000";

/** The env with the Plunk secrets set (synthetic values). Requests go to a fake fetch only. */
function plunkEnv(): Env {
  return { ...env(), PLUNK_SECRET_KEY: plunkKey, EMAIL_FROM: "hello@mail.example.test" };
}

/** A fake Plunk API: records each /v1/send body and answers `status`. Never reaches Plunk. */
function fakePlunk(status = 200) {
  const sent: Record<string, unknown>[] = [];
  let calls = 0;
  const fetch = async (url: string, init: RequestInit) => {
    calls++;
    if (!url.endsWith("/v1/send")) throw new Error("unexpected Plunk path");
    if (status !== 200) return new Response(JSON.stringify({ success: false, error: { code: "INTERNAL_SERVER_ERROR" } }), { status });
    sent.push(JSON.parse(String(init.body)) as Record<string, unknown>);
    return new Response(JSON.stringify({ success: true, data: { emails: [{ status: "queued" }] } }), { status: 200 });
  };
  return {
    fetch,
    sent,
    get calls() {
      return calls;
    },
  };
}

/** A fake BOOK_ROOM namespace: records which room was asked to do what. */
const rooms = {
  calls: [] as string[],
  fail: false,
  namespace: {
    idFromName: (name: string) => name,
    get: (id: unknown) => ({
      wipe: async () => {
        if (rooms.fail) throw new Error("synthetic room outage");
        rooms.calls.push(`wipe:${String(id)}`);
      },
      removePages: async (pageIds: readonly string[]) => {
        rooms.calls.push(`pages:${String(id)}:${[...pageIds].join(",")}`);
      },
    }),
  },
};

async function queue(r2Key: string) {
  await media.put(r2Key, new Uint8Array([1]).buffer, { httpMetadata: { contentType: "image/png" }, onlyIf: { etagDoesNotMatch: "*" } });
  await db.prepare("INSERT INTO media_deletion (r2_key, request_id, requested_at) VALUES (?, ?, ?)").bind(r2Key, "req-synthetic", Date.now()).run();
}

async function queued(): Promise<unknown[]> {
  return (await db.prepare("SELECT r2_key FROM media_deletion").bind().all()).results;
}

beforeAll(async () => {
  const proxy = await getPlatformProxy<{ DB: D1Like; MEDIA: MediaR2Binding }>({ configPath: path.join(workerRoot, "wrangler.jsonc"), persist: false });
  db = proxy.env.DB;
  media = proxy.env.MEDIA;
  dispose = () => proxy.dispose();
  for (const file of readdirSync(migrationsDir).filter((f) => f.endsWith(".sql")).sort()) {
    for (const statement of readFileSync(path.join(migrationsDir, file), "utf8").split("--> statement-breakpoint")) {
      if (statement.trim()) await db.prepare(statement).run();
    }
  }
}, 60_000);

afterAll(async () => {
  await dispose();
});

describe("retention sweep: the media deletion queue (SS-66)", () => {
  it("acts as the retention job, never the backup job", () => {
    expect(retentionActor).toEqual({ kind: "system", job: "retention" });
  });

  it("allowed: deletes every queued object from R2 and empties the queue", async () => {
    await queue(objectKey(1));
    await queue(objectKey(2));
    const log = memoryLogger();
    await handleRetention(job, { env: env(), log, attempt: 1 });
    expect(await media.get(objectKey(1))).toBeNull();
    expect(await media.get(objectKey(2))).toBeNull();
    expect(await queued()).toEqual([]);
    expect(log.entries.find((e) => e.event === "retention.rule.completed" && e.fields.rule === "deleted-media")).toMatchObject({ fields: { deleted: 2 } });
  });

  it("an R2 failure fails the sweep (retry, then alert) and keeps the key queued", async () => {
    await queue(objectKey(3));
    const broken: MediaR2Binding = { ...media, get: (k) => media.get(k), put: (...a) => media.put(...a), delete: () => Promise.reject(new Error("synthetic R2 outage")) };
    const log = memoryLogger();
    await expect(handleRetention(job, { env: { ...env(), MEDIA: broken }, log, attempt: 1 })).rejects.toBeInstanceOf(RetentionRuleFailedError);
    expect(log.entries.find((e) => e.event === "retention.rule.failed")).toMatchObject({ level: "error", fields: { rule: "deleted-media", alert: true } });
    expect(await queued()).toHaveLength(1);
    expect(await media.get(objectKey(3))).not.toBeNull();
  });

  it("denied: the same rule run as the backup job is refused and deletes nothing", async () => {
    const { createDatabase, purgeDeletedMedia } = await import("@storybook-studio/db/access");
    const access = { db: createDatabase(db as never), actor: { kind: "system", job: "backup" } as const };
    await expect(purgeDeletedMedia(access, media)).rejects.toMatchObject({ reason: "system_not_allowed" });
    expect(await queued()).toHaveLength(1);
    // The real rule (as the retention job) then clears it.
    await createRetentionHandler([deletedMediaRule])(job, { env: env(), log: memoryLogger(), attempt: 2 });
    expect(await queued()).toEqual([]);
  });
});

const day = 86_400_000;

async function exec(sql: string, ...values: unknown[]) {
  await db.prepare(sql).bind(...values).run();
}

/** A family that withdrew consent 31 days ago, with one child, scheduled for deletion. */
async function withdrawnFamily(n: number, { held = false } = {}) {
  const fam = `fam-j${n}`;
  const withdrawnAt = Date.now() - 31 * day;
  await exec("INSERT INTO family (id, legal_hold, created_at, updated_at) VALUES (?, ?, ?, ?)", fam, held ? 1 : 0, 0, 0);
  await exec(
    "INSERT INTO parent_user (id, family_id, role, name, email, email_verified, created_at, updated_at) VALUES (?, ?, 'owner', 'Parent J', ?, 1, 0, 0)",
    `parent-j${n}`,
    fam,
    `parent-j${n}@example.test`,
  );
  await exec(
    "INSERT INTO consent_record (id, family_id, parent_user_id, purpose, action, method, notice_version, recorded_at) VALUES (?, ?, ?, 'vpc', 'granted', 'local_test', 'n', ?)",
    `cr-g${n}`,
    fam,
    `parent-j${n}`,
    withdrawnAt - day,
  );
  await exec(
    "INSERT INTO consent_record (id, family_id, parent_user_id, purpose, action, method, notice_version, recorded_at) VALUES (?, ?, ?, 'vpc', 'revoked', NULL, 'n', ?)",
    `cr-r${n}`,
    fam,
    `parent-j${n}`,
    withdrawnAt,
  );
  await exec(
    "INSERT INTO child_profile (id, family_id, nickname, age_band, avatar, pin_hash, ai_level, created_at, updated_at) VALUES (?, ?, 'Kid J', '5-8', 'avatar-fox', 'hash:synthetic', 'off', 0, 0)",
    `kid-j${n}`,
    fam,
  );
  await exec(
    "INSERT INTO withdrawal_deletion (id, family_id, status, withdrawn_at, delete_after) VALUES (?, ?, 'scheduled', ?, ?)",
    `wd-j${n}`,
    fam,
    withdrawnAt,
    withdrawnAt + 30 * day,
  );
  return { fam, kid: `kid-j${n}` };
}

async function childCount(fam: string): Promise<number> {
  return (await db.prepare("SELECT id FROM child_profile WHERE family_id = ?").bind(fam).all()).results.length;
}

function outbox(): EmailSender & { readonly sent: OutgoingEmail[] } {
  const sent: OutgoingEmail[] = [];
  return { sent, send: async (m) => void sent.push(m) };
}

describe("retention sweep: deletion after a consent withdrawal (SS-66)", () => {
  it("allowed: deletes a due family's child data and emails the parent that it's done", async () => {
    const w = await withdrawnFamily(1);
    const mail = outbox();
    const log = memoryLogger();
    await createRetentionHandler([withdrawalDeletionRule, createWithdrawalReminderRule(() => mail)])(job, { env: env(), log, attempt: 1 });
    expect(await childCount(w.fam)).toBe(0);
    expect(mail.sent.map((m) => m.to)).toContain("parent-j1@example.test");
    expect(log.entries.find((e) => e.event === "retention.rule.completed" && e.fields.rule === "withdrawal-deletions")).toMatchObject({ fields: { deleted: 1 } });
    // No child content in any log line.
    expect(JSON.stringify(log.entries)).not.toContain("Kid J");
  });

  it("fails safe without an email sender: the deletion still runs, a warning is logged, the sweep succeeds", async () => {
    const w = await withdrawnFamily(2);
    const log = memoryLogger();
    await createRetentionHandler([withdrawalDeletionRule, createWithdrawalReminderRule(() => undefined)])(job, { env: env(), log, attempt: 1 });
    expect(await childCount(w.fam)).toBe(0);
    expect(log.entries.find((e) => e.event === "retention.reminder.skipped")).toMatchObject({ level: "warn", fields: { reason: "email_not_configured" } });
  });

  it("the Worker's own sender: none without the Plunk secrets, so the default rule skips", async () => {
    const { emailSenderFor } = await import("../email");
    expect(emailSenderFor(env())).toBeUndefined();
  });

  it("with the Plunk secrets, the reminders go through Plunk (a fake fetch) and carry no child content", async () => {
    const w = await withdrawnFamily(9);
    const plunk = fakePlunk();
    const { emailSenderFor } = await import("../email");
    const log = memoryLogger();
    await createRetentionHandler([withdrawalDeletionRule, createWithdrawalReminderRule((e) => emailSenderFor(e, plunk.fetch))])(job, { env: plunkEnv(), log, attempt: 1 });
    expect(await childCount(w.fam)).toBe(0);
    expect(plunk.sent.map((b) => b.to)).toContain("parent-j9@example.test");
    for (const body of plunk.sent) expect(JSON.stringify(body)).not.toMatch(/Kid J/);
    expect(log.entries.find((e) => e.event === "retention.reminder.skipped")).toBeUndefined();
  });

  it("a failing send fails the sweep (retry, then alert)", async () => {
    await withdrawnFamily(3);
    const broken: EmailSender = { send: () => Promise.reject(new Error("synthetic")) };
    const log = memoryLogger();
    await expect(createRetentionHandler([withdrawalDeletionRule, createWithdrawalReminderRule(() => broken)])(job, { env: env(), log, attempt: 1 })).rejects.toBeInstanceOf(
      RetentionRuleFailedError,
    );
    expect(log.entries.find((e) => e.event === "retention.rule.failed")).toMatchObject({ fields: { rule: "withdrawal-reminders", alert: true } });
  });

  it("a family on legal hold is kept, with a warning", async () => {
    const w = await withdrawnFamily(4, { held: true });
    const log = memoryLogger();
    await createRetentionHandler([withdrawalDeletionRule])(job, { env: env(), log, attempt: 1 });
    expect(await childCount(w.fam)).toBe(1);
    expect(log.entries.find((e) => e.event === "retention.withdrawal.held")).toMatchObject({ level: "warn", fields: { families: 1 } });
  });

  it("cross-family: a family that still consents is never touched", async () => {
    const fam = "fam-j-keep";
    await exec("INSERT INTO family (id, legal_hold, created_at, updated_at) VALUES (?, 0, 0, 0)", fam);
    await exec(
      "INSERT INTO child_profile (id, family_id, nickname, age_band, avatar, pin_hash, ai_level, created_at, updated_at) VALUES ('kid-j-keep', ?, 'Kid K', '5-8', 'avatar-fox', 'hash:synthetic', 'off', 0, 0)",
      fam,
    );
    await createRetentionHandler([withdrawalDeletionRule])(job, { env: env(), log: memoryLogger(), attempt: 1 });
    expect(await childCount(fam)).toBe(1);
  });

  it("denied: run as the backup job, the deletion is refused and fails the rule", async () => {
    const w = await withdrawnFamily(5);
    const { createDatabase, purgeWithdrawnChildData } = await import("@storybook-studio/db/access");
    await expect(purgeWithdrawnChildData({ db: createDatabase(db as never), actor: { kind: "system", job: "backup" } }, { bucket: media })).rejects.toMatchObject({
      reason: "system_not_allowed",
    });
    expect(await childCount(w.fam)).toBe(1);
  });
});

describe("retention sweep: AI rate-limit windows (SS-34)", () => {
  const hour = 3_600_000;

  async function windows(): Promise<unknown[]> {
    return (await db.prepare("SELECT id FROM ai_quota_window ORDER BY id").bind().all()).results;
  }

  beforeAll(async () => {
    await db.prepare("INSERT OR IGNORE INTO family (id, created_at, updated_at) VALUES (?, ?, ?)").bind("fam-quota", Date.now(), Date.now()).run();
  });

  async function addWindow(id: string, windowStart: number) {
    await db
      .prepare("INSERT INTO ai_quota_window (id, family_id, child_profile_id, scope, subject_id, window_start, units) VALUES (?, ?, NULL, 'family', ?, ?, 3)")
      .bind(id, "fam-quota", "fam-quota", windowStart)
      .run();
  }

  it("allowed: deletes every ended window (an hour ago included) and keeps the current one", async () => {
    await addWindow("win-old", Date.now() - 30 * hour);
    await addWindow("win-hour", Date.now() - hour);
    // The next minute's window, so the test never straddles a minute boundary.
    await addWindow("win-new", Math.floor(Date.now() / 60_000) * 60_000 + 60_000);
    const log = memoryLogger();
    await createRetentionHandler([aiQuotaWindowsRule])(job, { env: env(), log, attempt: 1 });
    expect(await windows()).toEqual([{ id: "win-new" }]);
    expect(log.entries.find((e) => e.event === "retention.rule.completed" && e.fields.rule === "ai-quota-windows")).toMatchObject({ fields: { deleted: 2 } });
  });

  it("denied: run as the backup job, the purge is refused and deletes nothing", async () => {
    await addWindow("win-old-2", Date.now() - 30 * hour);
    const { createDatabase, purgeExpiredAiQuota } = await import("@storybook-studio/db/access");
    const access = { db: createDatabase(db as never), actor: { kind: "system", job: "backup" } as const };
    await expect(purgeExpiredAiQuota(access)).rejects.toMatchObject({ reason: "system_not_allowed" });
    expect(await windows()).toContainEqual({ id: "win-old-2" });
  });

  it("cross-family: a parent of any family can't run it", async () => {
    const { createDatabase, purgeExpiredAiQuota } = await import("@storybook-studio/db/access");
    const access = { db: createDatabase(db as never), actor: { kind: "parent", parentUserId: "parent-x", familyId: "fam-quota", grownUpPinVerified: true } as const };
    await expect(purgeExpiredAiQuota(access)).rejects.toMatchObject({ reason: "system_only" });
  });

  it("a D1 failure fails the sweep (retry, then alert)", async () => {
    const broken = { prepare: () => { throw new Error("synthetic D1 outage"); } };
    const log = memoryLogger();
    await expect(createRetentionHandler([aiQuotaWindowsRule])(job, { env: { ...env(), DB: broken as never }, log, attempt: 1 })).rejects.toBeInstanceOf(RetentionRuleFailedError);
    expect(log.entries.find((e) => e.event === "retention.rule.failed")).toMatchObject({ level: "error", fields: { rule: "ai-quota-windows", alert: true } });
  });
});

describe("retention sweep: the SS-115 schedule rules", () => {
  /** A family with a child and a draft last edited `editedDaysAgo` days ago, with a drawing in R2. */
  async function familyWithDraft(tag: string, editedDaysAgo: number) {
    const fam = `fam-r${tag}`;
    const now = Date.now();
    await exec("INSERT INTO family (id, legal_hold, created_at, updated_at) VALUES (?, 0, ?, ?)", fam, now, now);
    await exec(
      "INSERT INTO parent_user (id, family_id, role, name, email, email_verified, created_at, updated_at, last_signed_in_at) VALUES (?, ?, 'owner', 'Parent R', ?, 1, ?, ?, ?)",
      `parent-r${tag}`,
      fam,
      `parent-r${tag}@example.test`,
      now,
      now,
      now,
    );
    await exec(
      "INSERT INTO child_profile (id, family_id, nickname, age_band, avatar, pin_hash, ai_level, created_at, updated_at) VALUES (?, ?, 'Kid R', '5-8', 'avatar-fox', 'hash:synthetic', 'off', 0, 0)",
      `kid-r${tag}`,
      fam,
    );
    await exec(
      "INSERT INTO book (id, family_id, title, mode, status, last_edited_at, created_at, updated_at) VALUES (?, ?, 'Synthetic draft R', 'kid', 'draft', ?, 0, 0)",
      `book-r${tag}`,
      fam,
      now - editedDaysAgo * day,
    );
    const key = `media/00000000-0000-4000-b000-${tag.padStart(12, "0")}`;
    await media.put(key, new Uint8Array([1]).buffer, { httpMetadata: { contentType: "image/png" }, onlyIf: { etagDoesNotMatch: "*" } });
    await exec(
      "INSERT INTO asset (id, family_id, book_id, kind, status, r2_key, content_type, created_at) VALUES (?, ?, ?, 'drawing', 'ready', ?, 'image/png', ?)",
      `asset-r${tag}`,
      fam,
      `book-r${tag}`,
      key,
      now,
    );
    return { fam, book: `book-r${tag}`, key };
  }

  async function bookExists(id: string): Promise<boolean> {
    return (await db.prepare("SELECT id FROM book WHERE id = ?").bind(id).all()).results.length > 0;
  }

  it("enforces a rule for every schedule row it names, in one sweep", () => {
    expect(retentionRules.length).toBeGreaterThanOrEqual(13);
  });

  it("allowed: warns an 11-month draft, and deletes a 12-month draft warned 30 days ago, with its R2 file; others untouched", async () => {
    const warnOnly = await familyWithDraft("1", 340);
    const due = await familyWithDraft("2", 400);
    const fresh = await familyWithDraft("3", 10);
    await exec(
      "INSERT INTO retention_warning (id, family_id, book_id, kind, stage, recorded_at, deletes_after) VALUES ('rw-2', ?, ?, 'untouched_draft', 'draft_11_months', ?, ?)",
      due.fam,
      due.book,
      Date.now() - 31 * day,
      Date.now() - day,
    );
    const log = memoryLogger();
    await createRetentionHandler([retentionWarningsRule, createRetentionWarningEmailRule(() => undefined), untouchedDraftsRule])(job, { env: env(), log, attempt: 1 });
    expect(await bookExists(due.book)).toBe(false);
    expect(await media.get(due.key)).toBeNull();
    expect(await bookExists(warnOnly.book)).toBe(true);
    expect(await bookExists(fresh.book)).toBe(true);
    const warnings = (await db.prepare("SELECT book_id FROM retention_warning WHERE family_id = ?").bind(warnOnly.fam).all()).results;
    expect(warnings).toEqual([{ book_id: warnOnly.book }]);
    expect(log.entries.find((e) => e.event === "retention.rule.completed" && e.fields.rule === "untouched-drafts")).toMatchObject({ fields: { deleted: 1 } });
    // Fail safe: no mailer yet, so the warning waits in the outbox, and a warning is logged.
    expect(log.entries.find((e) => e.event === "retention.warning_email.skipped")).toMatchObject({ level: "warn", fields: { reason: "email_not_configured" } });
    expect(JSON.stringify(log.entries)).not.toMatch(/Synthetic draft|Kid R/);
  });

  it("the Worker's own mailer: none without the Plunk secrets", async () => {
    const { mailerFor } = await import("../email");
    expect(mailerFor(env())).toBeUndefined();
  });

  it("the Worker's own mailer: half-set Plunk secrets fail the rule (alert), not a silent skip", async () => {
    await familyWithDraft("8", 340);
    const half: Env = { ...env(), PLUNK_SECRET_KEY: plunkKey };
    const log = memoryLogger();
    await expect(createRetentionHandler([retentionWarningsRule, createRetentionWarningEmailRule()])(job, { env: half, log, attempt: 1 })).rejects.toBeInstanceOf(
      RetentionRuleFailedError,
    );
    expect(log.entries.find((e) => e.event === "retention.rule.failed")).toMatchObject({ fields: { rule: "retention-warning-emails", alert: true } });
    await exec("DELETE FROM retention_warning WHERE family_id = 'fam-r8'");
  });

  it("the outbox drains through Plunk on the next sweep: a failed send stays in the outbox and is retried; no child content in the email", async () => {
    const f = await familyWithDraft("7", 340);
    const { mailerFor } = await import("../email");
    const emailedAt = async () =>
      (await db.prepare("SELECT emailed_at FROM retention_warning WHERE family_id = ?").bind(f.fam).all()).results as { emailed_at: number | null }[];

    // First sweep: Plunk answers 500. The rule fails (retry, alert) and the warning stays unsent.
    const down = fakePlunk(500);
    await expect(
      createRetentionHandler([retentionWarningsRule, createRetentionWarningEmailRule((e) => mailerFor(e, down.fetch))])(job, { env: plunkEnv(), log: memoryLogger(), attempt: 1 }),
    ).rejects.toBeInstanceOf(RetentionRuleFailedError);
    expect(down.calls).toBeGreaterThanOrEqual(1);
    expect(await emailedAt()).toEqual([{ emailed_at: null }]);

    // Next sweep: Plunk accepts it. The outbox drains, the warning is marked sent.
    const up = fakePlunk();
    const log = memoryLogger();
    await createRetentionHandler([retentionWarningsRule, createRetentionWarningEmailRule((e) => mailerFor(e, up.fetch))])(job, { env: plunkEnv(), log, attempt: 1 });
    expect(up.sent.filter((b) => b.to === "parent-r7@example.test")).toHaveLength(1);
    const [row] = await emailedAt();
    expect(row?.emailed_at).not.toBeNull();
    for (const body of up.sent) expect(body).toMatchObject({ subscribed: false, from: { email: "hello@mail.example.test" } });
    // No child content: no nickname, no book title, no book or family ID.
    expect(JSON.stringify(up.sent)).not.toMatch(/Kid R|Synthetic draft|book-r7|fam-r7|kid-r7/);
    expect(JSON.stringify(log.entries)).not.toMatch(/parent-r7@|Kid R|Synthetic draft/);

    // A third sweep sends nothing more.
    const again = fakePlunk();
    await createRetentionHandler([retentionWarningsRule, createRetentionWarningEmailRule((e) => mailerFor(e, again.fetch))])(job, { env: plunkEnv(), log: memoryLogger(), attempt: 1 });
    expect(again.sent.filter((b) => b.to === "parent-r7@example.test")).toEqual([]);
    await exec("DELETE FROM retention_warning WHERE family_id = ?", f.fam);
  });

  it("a draft warned too recently is kept", async () => {
    const due = await familyWithDraft("4", 400);
    await exec(
      "INSERT INTO retention_warning (id, family_id, book_id, kind, stage, recorded_at, deletes_after) VALUES ('rw-4', ?, ?, 'untouched_draft', 'draft_11_months', ?, ?)",
      due.fam,
      due.book,
      Date.now() - 5 * day,
      Date.now() + 25 * day,
    );
    await createRetentionHandler([untouchedDraftsRule])(job, { env: env(), log: memoryLogger(), attempt: 1 });
    expect(await bookExists(due.book)).toBe(true);
  });

  it("denied: run as the backup job, the draft deletion is refused and deletes nothing", async () => {
    const due = await familyWithDraft("5", 400);
    await exec(
      "INSERT INTO retention_warning (id, family_id, book_id, kind, stage, recorded_at, deletes_after) VALUES ('rw-5', ?, ?, 'untouched_draft', 'draft_11_months', ?, ?)",
      due.fam,
      due.book,
      Date.now() - 31 * day,
      Date.now() - day,
    );
    const { createDatabase, purgeUntouchedDrafts } = await import("@storybook-studio/db/access");
    await expect(purgeUntouchedDrafts({ db: createDatabase(db as never), actor: { kind: "system", job: "backup" } }, media)).rejects.toMatchObject({
      reason: "system_not_allowed",
    });
    expect(await bookExists(due.book)).toBe(true);
  });

  it("the sign-in records rule deletes expired parent sessions", async () => {
    const f = await familyWithDraft("6", 1);
    await exec("INSERT INTO auth_session (id, parent_user_id, token, expires_at, created_at, updated_at) VALUES ('sess-r6', ?, 'tok-r6-synthetic', ?, 0, 0)", `parent-r6`, Date.now() - 1);
    const log = memoryLogger();
    await createRetentionHandler([signInRecordsRule])(job, { env: env(), log, attempt: 1 });
    expect((await db.prepare("SELECT id FROM auth_session WHERE id = 'sess-r6'").bind().all()).results).toEqual([]);
    expect(f.fam).toBe("fam-r6");
  });

  // SS-171: the staff sign-in records rule, in the sweep, as the retention job.
  it("the staff auth records rule deletes expired staff sessions and old audit events, and keeps live ones", async () => {
    const now = Date.now();
    await exec("INSERT INTO staff_user (id, handle, name, email, email_verified, role, two_factor_enabled, created_at, updated_at) VALUES ('staff-r1', 'staff-r1', 'staff-r1', 'staff-r1@example.test', 1, 'admin', 1, 0, 0)");
    await exec("INSERT INTO staff_auth_session (id, staff_user_id, token, expires_at, created_at, updated_at) VALUES ('ssess-old', 'staff-r1', 'tok-staff-old', ?, 0, 0)", now - 1);
    await exec("INSERT INTO staff_auth_session (id, staff_user_id, token, expires_at, created_at, updated_at) VALUES ('ssess-live', 'staff-r1', 'tok-staff-live', ?, 0, 0)", now + 3_600_000);
    await exec("INSERT INTO staff_auth_event (id, staff_handle, kind, occurred_at) VALUES ('sev-old', 'staff-r1', 'sign_in', ?)", now - 366 * 86_400_000);
    await exec("INSERT INTO staff_auth_event (id, staff_handle, kind, occurred_at) VALUES ('sev-new', 'staff-r1', 'sign_in', ?)", now - 86_400_000);
    const log = memoryLogger();
    await createRetentionHandler([staffAuthRecordsRule])(job, { env: env(), log, attempt: 1 });
    const sessions = (await db.prepare("SELECT id FROM staff_auth_session ORDER BY id").bind().all()).results;
    expect(sessions).toEqual([{ id: "ssess-live" }]);
    const events = (await db.prepare("SELECT id FROM staff_auth_event WHERE id IN ('sev-old', 'sev-new')").bind().all()).results;
    expect(events).toEqual([{ id: "sev-new" }]);
    expect(staffAuthRecordsRule.enforces).toEqual(["staff_accounts", "staff_sessions", "staff_sign_in_audit", "staff_view_trail"]);
  });

  // SS-45: the waitlist rule, in the sweep, as the retention job. Synthetic addresses.
  it("the waitlist rule deletes unconfirmed addresses after 7 days and confirmed ones after 24 months, and logs counts only", async () => {
    const now = Date.now();
    const entry = (id: string, createdAgoDays: number, confirmedAgoDays: number | null) =>
      exec(
        "INSERT INTO waitlist_entry (id, email, adult_attested_at, created_at, confirmed_at, confirm_token_hash, confirm_expires_at, email_window_started_at) VALUES (?, ?, ?, ?, ?, 'synthetic-hash', ?, ?)",
        id, `${id}@example.test`, now - createdAgoDays * day, now - createdAgoDays * day, confirmedAgoDays === null ? null : now - confirmedAgoDays * day, now - createdAgoDays * day + day, now - createdAgoDays * day,
      );
    await entry("wl-new", 0, null);
    await entry("wl-unconfirmed-old", 8, null);
    await entry("wl-confirmed", 100, 99);
    await entry("wl-confirmed-old", 732, 731);
    const log = memoryLogger();
    await createRetentionHandler([waitlistRule])(job, { env: env(), log, attempt: 1 });
    expect((await db.prepare("SELECT id, confirm_token_hash FROM waitlist_entry ORDER BY id").bind().all()).results).toEqual([
      { id: "wl-confirmed", confirm_token_hash: null },
      { id: "wl-new", confirm_token_hash: "synthetic-hash" },
    ]);
    expect(log.entries.find((e) => e.event === "retention.waitlist")).toMatchObject({ level: "info", fields: { unconfirmed: 1, expired: 1, linksCleared: 1 } });
    expect(JSON.stringify(log.entries)).not.toContain("example.test");
    expect(waitlistRule.enforces).toEqual(["waitlist"]);
    await exec("DELETE FROM waitlist_entry");
  });

  it("denied: the waitlist purge run as the backup job, the print job or a parent deletes nothing", async () => {
    const now = Date.now();
    await exec(
      "INSERT INTO waitlist_entry (id, email, adult_attested_at, created_at, email_window_started_at) VALUES ('wl-denied', 'wl-denied@example.test', ?, ?, ?)",
      now - 30 * day, now - 30 * day, now - 30 * day,
    );
    // The denial's audit row is filed under the parent's family, so it has to exist.
    await exec("INSERT INTO family (id, legal_hold, created_at, updated_at) VALUES ('fam-wl', 0, 0, 0)");
    const { createDatabase, purgeWaitlist } = await import("@storybook-studio/db/access");
    const d1 = createDatabase(db as never);
    await expect(purgeWaitlist({ db: d1, actor: { kind: "system", job: "backup" } })).rejects.toMatchObject({ reason: "system_not_allowed" });
    await expect(purgeWaitlist({ db: d1, actor: { kind: "system", job: "print" } })).rejects.toMatchObject({ reason: "system_not_allowed" });
    await expect(purgeWaitlist({ db: d1, actor: { kind: "parent", parentUserId: "parent-wl", familyId: "fam-wl", grownUpPinVerified: true } })).rejects.toMatchObject({ reason: "system_only" });
    expect((await db.prepare("SELECT id FROM waitlist_entry").bind().all()).results).toEqual([{ id: "wl-denied" }]);
    await createRetentionHandler([waitlistRule])(job, { env: env(), log: memoryLogger(), attempt: 1 });
    expect((await db.prepare("SELECT id FROM waitlist_entry").bind().all()).results).toEqual([]);
  });

  // SS-190: the god view trail, in the same rule: views whose staff session
  // ended are closed, and views that ended over a year ago go with their pages.
  it("the staff auth records rule closes orphaned god views and deletes year-old ones", async () => {
    const now = Date.now();
    const view = (id: string, session: string, ended: number | null) =>
      exec(
        "INSERT INTO staff_view_session (id, staff_user_id, staff_handle, staff_session_id, family_id, parent_user_id, reason, token_hash, started_at, ended_at, end_reason) VALUES (?, 'staff-r1', 'staff-r1', ?, 'fam-x', 'parent-x', 'synthetic support ticket', ?, ?, ?, ?)",
        id, session, ended === null ? `hash-${id}` : null, now - 400 * day, ended, ended === null ? null : "exit",
      );
    await view("view-old", "ssess-gone", now - 366 * day);
    await view("view-recent", "ssess-gone", now - 10 * day);
    await view("view-orphan", "ssess-gone", null);
    await view("view-live", "ssess-live", null);
    await exec("INSERT INTO staff_view_page (id, view_id, path, viewed_at) VALUES ('svp-old', 'view-old', '/family', ?)", now - 366 * day);
    const log = memoryLogger();
    await createRetentionHandler([staffAuthRecordsRule])(job, { env: env(), log, attempt: 1 });
    const rows = (await db.prepare("SELECT id, end_reason, token_hash FROM staff_view_session ORDER BY id").bind().all()).results;
    expect(rows).toEqual([
      { id: "view-live", end_reason: null, token_hash: "hash-view-live" },
      { id: "view-orphan", end_reason: "staff_session_ended", token_hash: null },
      { id: "view-recent", end_reason: "exit", token_hash: null },
    ]);
    expect((await db.prepare("SELECT id FROM staff_view_page").bind().all()).results).toEqual([]);
  });

  it("the deletion window alerts on files queued past the 7-day target", async () => {
    await exec("DELETE FROM media_deletion");
    await exec("INSERT INTO media_deletion (r2_key, request_id, requested_at) VALUES ('media/00000000-0000-4000-b000-999999999999', 'req-late', ?)", Date.now() - 8 * day);
    const log = memoryLogger();
    await createRetentionHandler([deletionWindowRule])(job, { env: env(), log, attempt: 1 });
    expect(log.entries.find((e) => e.event === "retention.deletion.overdue")).toMatchObject({ level: "error", fields: { files: 1, alert: true } });
    await exec("DELETE FROM media_deletion");
  });
});

describe("retention sweep: expired legal holds (SS-167)", () => {
  async function holdOn(fam: string, id: string, expiresAt: number) {
    await exec(
      "INSERT INTO legal_hold (id, family_id, reason_code, set_by, set_at, expires_at) VALUES (?, ?, 'litigation', 'staff-synthetic', ?, ?)",
      id,
      fam,
      expiresAt - 30 * day,
      expiresAt,
    );
    await exec("UPDATE family SET legal_hold = 1 WHERE id = ?", fam);
  }

  it("runs first, so a withdrawal deletion a hold paused resumes in the same sweep", () => {
    expect(retentionRules[0]).toBe(legalHoldExpiryRule);
    expect(legalHoldExpiryRule.enforces).toEqual(["safety_holds"]);
  });

  it("allowed: ends an expired hold, and the paused deletion runs the same night; counts only in the logs", async () => {
    const w = await withdrawnFamily(30, { held: true });
    await holdOn(w.fam, "hold-j30", Date.now() - day);
    const log = memoryLogger();
    await createRetentionHandler([legalHoldExpiryRule, withdrawalDeletionRule])(job, { env: env(), log, attempt: 1 });
    expect(await childCount(w.fam)).toBe(0);
    const ended = (await db.prepare("SELECT clear_reason FROM legal_hold WHERE id = 'hold-j30'").bind().all()).results;
    expect(ended).toEqual([{ clear_reason: "expired" }]);
    expect(log.entries.find((e) => e.event === "retention.legal_hold.expired")).toMatchObject({ level: "info", fields: { holds: 1, released: 1, stillHeld: 0 } });
    // Never a family ID or a reason code in a log line.
    expect(JSON.stringify(log.entries)).not.toMatch(/fam-j30|litigation|hold-j30/);
  });

  it("cross-family: a hold not yet expired keeps its family's data, whatever another family's hold does", async () => {
    const kept = await withdrawnFamily(31, { held: true });
    const freed = await withdrawnFamily(32, { held: true });
    await holdOn(kept.fam, "hold-j31", Date.now() + 10 * day);
    await holdOn(freed.fam, "hold-j32", Date.now() - day);
    await createRetentionHandler([legalHoldExpiryRule, withdrawalDeletionRule])(job, { env: env(), log: memoryLogger(), attempt: 1 });
    expect(await childCount(kept.fam)).toBe(1);
    expect(await childCount(freed.fam)).toBe(0);
  });

  it("denied: run as the backup job, nothing is ended", async () => {
    const w = await withdrawnFamily(33, { held: true });
    await holdOn(w.fam, "hold-j33", Date.now() - day);
    const { createDatabase, expireLegalHolds, purgeLegalHoldRecords } = await import("@storybook-studio/db/access");
    const asBackup = { db: createDatabase(db as never), actor: { kind: "system", job: "backup" } as const };
    await expect(expireLegalHolds(asBackup)).rejects.toMatchObject({ reason: "system_not_allowed" });
    await expect(purgeLegalHoldRecords(asBackup)).rejects.toMatchObject({ reason: "system_not_allowed" });
    const asParent = { db: createDatabase(db as never), actor: { kind: "parent", parentUserId: "parent-j33", familyId: w.fam, grownUpPinVerified: true } as const };
    await expect(expireLegalHolds(asParent)).rejects.toMatchObject({ reason: "system_only" });
    expect((await db.prepare("SELECT cleared_at FROM legal_hold WHERE id = 'hold-j33'").bind().all()).results).toEqual([{ cleared_at: null }]);
    expect(await childCount(w.fam)).toBe(1);
  });

  it("a D1 failure fails the sweep (retry, then alert)", async () => {
    const broken = { ...env(), DB: { prepare: () => { throw new Error("synthetic D1 outage"); } } };
    await expect(createRetentionHandler([legalHoldExpiryRule])(job, { env: broken as Env, log: memoryLogger(), attempt: 1 })).rejects.toBeInstanceOf(RetentionRuleFailedError);
  });
});

describe("retention sweep: whole-account deletions (SS-165)", () => {
  /** A family whose parent asked to delete the account, with a child, a file in R2 and an order. */
  async function closingFamily(n: number, opts: { held?: boolean; completedDaysAgo?: number } = {}) {
    const fam = `fam-acct-${n}`;
    const key = objectKey(5000 + n);
    await exec("INSERT INTO family (id, legal_hold, created_at, updated_at) VALUES (?, ?, ?, ?)", fam, opts.held ? 1 : 0, Date.now(), Date.now());
    await exec(
      "INSERT INTO parent_user (id, family_id, role, name, email, email_verified, created_at, updated_at) VALUES (?, ?, 'owner', 'Synthetic Parent', ?, 1, ?, ?)",
      `parent-acct-${n}`,
      fam,
      `parent-acct-${n}@example.test`,
      Date.now(),
      Date.now(),
    );
    await exec(
      "INSERT INTO child_profile (id, family_id, nickname, age_band, avatar, pin_hash, ai_level, created_at, updated_at) VALUES (?, ?, 'Kid Acct', '5-8', 'avatar-fox', 'hash:synthetic', 'off', ?, ?)",
      `kid-acct-${n}`,
      fam,
      Date.now(),
      Date.now(),
    );
    await media.put(key, new Uint8Array([1]).buffer, { httpMetadata: { contentType: "image/png" }, onlyIf: { etagDoesNotMatch: "*" } });
    await exec(
      "INSERT INTO asset (id, family_id, kind, status, r2_key, content_type, created_by_child_profile_id, created_at) VALUES (?, ?, 'drawing', 'ready', ?, 'image/png', ?, ?)",
      `asset-acct-${n}`,
      fam,
      key,
      `kid-acct-${n}`,
      Date.now(),
    );
    await exec("INSERT INTO consent_record (id, family_id, purpose, action, method, notice_version, recorded_at) VALUES (?, ?, 'vpc', 'granted', 'card_check', 'test-1', ?)", `consent-acct-${n}`, fam, Date.now());
    const completed = opts.completedDaysAgo;
    await exec(
      "INSERT INTO account_deletion (id, family_id, status, requested_at, completed_at) VALUES (?, ?, ?, ?, ?)",
      `acct-del-${n}`,
      fam,
      completed === undefined ? "pending" : "completed",
      Date.now(),
      completed === undefined ? null : Date.now() - completed * day,
    );
    return { fam, key };
  }

  async function rows(sql: string, ...values: unknown[]) {
    return (await db.prepare(sql).bind(...values).all()).results;
  }

  it("runs right after the legal-hold expiry, so a request a hold paused runs the same night", () => {
    expect(retentionRules[1]).toBe(accountDeletionsRule);
    expect(accountDeletionsRule.enforces).toEqual(["account_deletion"]);
    expect(closedAccountsRule.enforces).toEqual(["consent_records", "account_deletion"]);
  });

  it("allowed: finishes a pending request (rows, R2 object, parent), keeps what the schedule keeps; counts only in the logs", async () => {
    const a = await closingFamily(1);
    const log = memoryLogger();
    await createRetentionHandler([accountDeletionsRule])(job, { env: env(), log, attempt: 1 });
    expect(await rows("SELECT id FROM child_profile WHERE family_id = ?", a.fam)).toEqual([]);
    expect(await rows("SELECT id FROM parent_user WHERE family_id = ?", a.fam)).toEqual([]);
    expect(await media.get(a.key)).toBeNull();
    expect(await rows("SELECT status FROM account_deletion WHERE family_id = ?", a.fam)).toEqual([{ status: "completed" }]);
    // The consent records are kept, ending in the revocation the deletion wrote.
    expect(await rows("SELECT action FROM consent_record WHERE family_id = ? ORDER BY recorded_at, rowid", a.fam)).toEqual([{ action: "granted" }, { action: "revoked" }]);
    expect(JSON.stringify(log.entries)).not.toMatch(/fam-acct-1|example\.test|Kid Acct/);
  });

  it("a request on legal hold waits, with a warning; the hold expiring releases it in the same sweep", async () => {
    const a = await closingFamily(2, { held: true });
    await exec(
      "INSERT INTO legal_hold (id, family_id, reason_code, set_by, set_at, expires_at) VALUES ('hold-acct-2', ?, 'litigation', 'staff-synthetic', ?, ?)",
      a.fam,
      Date.now() - 30 * day,
      Date.now() + 10 * day,
    );
    const log = memoryLogger();
    await createRetentionHandler([legalHoldExpiryRule, accountDeletionsRule])(job, { env: env(), log, attempt: 1 });
    expect(await rows("SELECT id FROM child_profile WHERE family_id = ?", a.fam)).toHaveLength(1);
    expect(log.entries.find((e) => e.event === "retention.account_deletion.held")).toMatchObject({ level: "warn", fields: { accounts: 1 } });

    await exec("UPDATE legal_hold SET expires_at = ? WHERE id = 'hold-acct-2'", Date.now() - day);
    await createRetentionHandler([legalHoldExpiryRule, accountDeletionsRule])(job, { env: env(), log: memoryLogger(), attempt: 1 });
    expect(await rows("SELECT id FROM child_profile WHERE family_id = ?", a.fam)).toEqual([]);
    expect(await media.get(a.key)).toBeNull();
  });

  it("cross-family: only families with a request are touched", async () => {
    const a = await closingFamily(3);
    const kept = await closingFamily(4, { completedDaysAgo: 1 });
    await createRetentionHandler([accountDeletionsRule])(job, { env: env(), log: memoryLogger(), attempt: 1 });
    expect(await rows("SELECT id FROM child_profile WHERE family_id = ?", a.fam)).toEqual([]);
    // A completed request is never run again: the child row seeded with it stays.
    expect(await rows("SELECT id FROM child_profile WHERE family_id = ?", kept.fam)).toHaveLength(1);
  });

  it("closed accounts: consent records and the audit log go 3 years after closing, then the empty family row", async () => {
    const old = await closingFamily(5, { completedDaysAgo: 3 * 365 + 2 });
    await exec("DELETE FROM child_profile WHERE family_id = ?", old.fam);
    await exec("DELETE FROM asset WHERE family_id = ?", old.fam);
    await exec("DELETE FROM parent_user WHERE family_id = ?", old.fam);
    const recent = await closingFamily(6, { completedDaysAgo: 30 });
    await createRetentionHandler([closedAccountsRule])(job, { env: env(), log: memoryLogger(), attempt: 1 });
    expect(await rows("SELECT id FROM family WHERE id = ?", old.fam)).toEqual([]);
    expect(await rows("SELECT id FROM consent_record WHERE family_id = ?", old.fam)).toEqual([]);
    expect(await rows("SELECT id FROM consent_record WHERE family_id = ?", recent.fam)).toHaveLength(1);
  });

  it("denied: run as the backup job or a parent, nothing is deleted", async () => {
    const a = await closingFamily(7);
    const { createDatabase, resumeAccountDeletions, purgeClosedAccounts } = await import("@storybook-studio/db/access");
    const asBackup = { db: createDatabase(db as never), actor: { kind: "system", job: "backup" } as const };
    await expect(resumeAccountDeletions(asBackup, { bucket: media })).rejects.toMatchObject({ reason: "system_not_allowed" });
    const asParent = { db: createDatabase(db as never), actor: { kind: "parent", parentUserId: "parent-acct-7", familyId: a.fam, grownUpPinVerified: true } as const };
    await expect(resumeAccountDeletions(asParent, { bucket: media })).rejects.toMatchObject({ reason: "system_only" });
    await closingFamily(8, { completedDaysAgo: 3 * 365 + 2 });
    await expect(purgeClosedAccounts(asBackup)).rejects.toMatchObject({ reason: "system_not_allowed" });
    expect(await rows("SELECT id FROM child_profile WHERE family_id = ?", a.fam)).toHaveLength(1);
    // The real rules then run as the retention job (the leftovers of this describe).
    await createRetentionHandler([accountDeletionsRule])(job, { env: env(), log: memoryLogger(), attempt: 2 });
    expect(await rows("SELECT id FROM child_profile WHERE family_id = ?", a.fam)).toEqual([]);
  });

  it("a D1 failure fails the sweep (retry, then alert)", async () => {
    const broken = { ...env(), DB: { prepare: () => { throw new Error("synthetic D1 outage"); } } };
    await expect(createRetentionHandler([accountDeletionsRule])(job, { env: broken as Env, log: memoryLogger(), attempt: 1 })).rejects.toBeInstanceOf(RetentionRuleFailedError);
    await expect(createRetentionHandler([closedAccountsRule])(job, { env: broken as Env, log: memoryLogger(), attempt: 1 })).rejects.toBeInstanceOf(RetentionRuleFailedError);
  });
});

describe("retention sweep: print files (SS-97)", () => {
  /** A print file of a family's book, its object in R2, created `createdDaysAgo` days ago. */
  async function printFile(tag: string, createdDaysAgo: number) {
    const fam = `fam-p${tag}`;
    const now = Date.now();
    await exec("INSERT INTO family (id, legal_hold, created_at, updated_at) VALUES (?, 0, ?, ?)", fam, now, now);
    await exec("INSERT INTO book (id, family_id, title, mode, status, last_edited_at, created_at, updated_at) VALUES (?, ?, 'Synthetic print P', 'kid', 'approved', ?, 0, 0)", `book-p${tag}`, fam, now);
    const key = `media/00000000-0000-4000-9000-${tag.padStart(12, "0")}`;
    await media.put(key, new Uint8Array([0x25]).buffer, { httpMetadata: { contentType: "application/pdf" }, onlyIf: { etagDoesNotMatch: "*" } });
    await exec(
      "INSERT INTO asset (id, family_id, book_id, kind, status, r2_key, content_type, created_at) VALUES (?, ?, ?, 'print_pdf', 'ready', ?, 'application/pdf', ?)",
      `pdf-p${tag}`,
      fam,
      `book-p${tag}`,
      key,
      now - createdDaysAgo * day,
    );
    return { fam, key, asset: `pdf-p${tag}` };
  }
  const exists = async (assetId: string) => (await db.prepare("SELECT id FROM asset WHERE id = ?").bind(assetId).all()).results.length > 0;

  it("enforces the print_files row", () => {
    expect(printFilesRule.enforces).toEqual(["print_files"]);
    expect(retentionRules).toContain(printFilesRule);
  });

  it("allowed: deletes a print file no job points at after a day, with its R2 object; a fresh one stays (cross-family)", async () => {
    const old = await printFile("1", 3);
    const fresh = await printFile("2", 0);
    const log = memoryLogger();
    await createRetentionHandler([printFilesRule])(job, { env: env(), log, attempt: 1 });
    expect(await exists(old.asset)).toBe(false);
    expect(await media.get(old.key)).toBeNull();
    expect(await exists(fresh.asset)).toBe(true);
    expect(await media.get(fresh.key)).not.toBeNull();
    expect(log.entries.find((e) => e.event === "retention.rule.completed" && e.fields.rule === "print-files")).toMatchObject({ fields: { deleted: 1 } });
    // Counts only: no family, book or key in the logs.
    expect(JSON.stringify(log.entries)).not.toContain(old.fam);
    expect(JSON.stringify(log.entries)).not.toContain(old.key);
  });

  it("a family on legal hold keeps its print files, with a warning", async () => {
    const held = await printFile("3", 5);
    await exec("UPDATE family SET legal_hold = 1 WHERE id = ?", held.fam);
    const log = memoryLogger();
    await createRetentionHandler([printFilesRule])(job, { env: env(), log, attempt: 1 });
    expect(await exists(held.asset)).toBe(true);
    expect(log.entries.find((e) => e.event === "retention.rule.held")).toMatchObject({ level: "warn", fields: { rule: "print-files", held: 1 } });
    await exec("UPDATE family SET legal_hold = 0 WHERE id = ?", held.fam);
  });

  it("denied: run as the backup job or the print job, nothing is deleted", async () => {
    const due = await printFile("4", 5);
    const { createDatabase, purgeExpiredPrintFiles } = await import("@storybook-studio/db/access");
    for (const job of ["backup", "print"] as const) {
      const access = { db: createDatabase(db as never), actor: { kind: "system", job } as const };
      await expect(purgeExpiredPrintFiles(access, media)).rejects.toMatchObject({ reason: "system_not_allowed" });
    }
    expect(await exists(due.asset)).toBe(true);
  });
});

// SS-166: the parents' download ZIPs, in R2 under export/ with a data_export row each.
describe("retention sweep: download ZIPs (SS-166)", () => {
  const exportKey = (n: number) => `export/00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

  async function zip(n: number, familyId: string, { expiresAt, downloadedAt = null }: { expiresAt: number; downloadedAt?: number | null }) {
    await media.put(exportKey(n), new Uint8Array([1]).buffer, { httpMetadata: { contentType: "application/zip" }, onlyIf: { etagDoesNotMatch: "*" } });
    await exec(
      "INSERT INTO data_export (id, family_id, r2_key, byte_size, created_at, expires_at, downloaded_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
      `zip-${n}`,
      familyId,
      exportKey(n),
      1,
      expiresAt - day,
      expiresAt,
      downloadedAt,
    );
  }

  async function zipRows(): Promise<unknown[]> {
    return (await db.prepare("SELECT id FROM data_export ORDER BY id").bind().all()).results;
  }

  it("allowed: deletes downloaded and 24-hour-old ZIPs (object and row), keeps fresh ones and a held family's", async () => {
    await exec("INSERT INTO family (id, legal_hold, created_at, updated_at) VALUES (?, 0, 0, 0), (?, 0, 0, 0), (?, 1, 0, 0)", "fam-z1", "fam-z2", "fam-z3");
    await zip(1, "fam-z1", { expiresAt: Date.now() - 1 });
    await zip(2, "fam-z2", { expiresAt: Date.now() + day, downloadedAt: Date.now() });
    await zip(3, "fam-z2", { expiresAt: Date.now() + day });
    await zip(4, "fam-z3", { expiresAt: Date.now() - 1 });
    const log = memoryLogger();
    await createRetentionHandler([dataExportsRule])(job, { env: env(), log, attempt: 1 });
    expect(await zipRows()).toEqual([{ id: "zip-3" }, { id: "zip-4" }]);
    expect(await media.get(exportKey(1))).toBeNull();
    expect(await media.get(exportKey(2))).toBeNull();
    expect(await media.get(exportKey(3))).not.toBeNull();
    expect(await media.get(exportKey(4))).not.toBeNull();
    expect(log.entries.find((e) => e.event === "retention.rule.completed" && e.fields.rule === "data-exports")).toMatchObject({ fields: { deleted: 2 } });
  });

  it("an R2 failure fails the sweep and keeps the row", async () => {
    await exec("INSERT INTO family (id, legal_hold, created_at, updated_at) VALUES (?, 0, 0, 0)", "fam-z4");
    await zip(5, "fam-z4", { expiresAt: Date.now() - 1 });
    const broken: MediaR2Binding = { ...media, get: (k) => media.get(k), put: (...a) => media.put(...a), delete: () => Promise.reject(new Error("synthetic R2 outage")) };
    await expect(createRetentionHandler([dataExportsRule])(job, { env: { ...env(), MEDIA: broken }, log: memoryLogger(), attempt: 1 })).rejects.toBeInstanceOf(RetentionRuleFailedError);
    expect(await zipRows()).toContainEqual({ id: "zip-5" });
  });

  it("denied: the rule's function as the backup job, or as a parent of another family, deletes nothing", async () => {
    const { createDatabase, purgeDataExports } = await import("@storybook-studio/db/access");
    const database = createDatabase(db as never);
    await exec("INSERT INTO family (id, legal_hold, created_at, updated_at) VALUES (?, 0, 0, 0)", "fam-other");
    await expect(purgeDataExports({ db: database, actor: { kind: "system", job: "backup" } }, media)).rejects.toMatchObject({ reason: "system_not_allowed" });
    await expect(
      purgeDataExports({ db: database, actor: { kind: "parent", parentUserId: "parent-z", familyId: "fam-other", grownUpPinVerified: true } }, media),
    ).rejects.toMatchObject({ reason: "system_only" });
    expect(await zipRows()).toContainEqual({ id: "zip-5" });
  });
});

describe("retention sweep: live editing rooms of deleted books and pages (SS-121)", () => {
  async function bookWithPages(fam: string, book: string, held = false) {
    await exec("INSERT INTO family (id, legal_hold, created_at, updated_at) VALUES (?, ?, 0, 0)", fam, held ? 1 : 0);
    await exec("INSERT INTO book (id, family_id, title, mode, last_edited_at, created_at, updated_at) VALUES (?, ?, 'Synthetic room book', 'kid', 0, 0, 0)", book, fam);
    await exec("INSERT INTO page (id, book_id, position, created_at, updated_at) VALUES (?, ?, 0, 0, 0), (?, ?, 1, 0, 0)", `${book}-p0`, book, `${book}-p1`, book);
  }

  async function outbox(): Promise<unknown[]> {
    return (await db.prepare("SELECT book_id, page_id FROM book_room_deletion ORDER BY book_id, page_id").bind().all()).results;
  }

  it("allowed: the sweep wipes a deleted book's room and trims a deleted page, then empties the outbox", async () => {
    rooms.calls = [];
    await exec("DELETE FROM book_room_deletion"); // rows earlier tests' deletions queued
    await bookWithPages("fam-room1", "book-room1");
    await bookWithPages("fam-room2", "book-room2");
    await exec("DELETE FROM book WHERE id = ?", "book-room1");
    await exec("DELETE FROM page WHERE id = ?", "book-room2-p1");
    const log = memoryLogger();
    await createRetentionHandler([bookRoomsRule])(job, { env: env(), log, attempt: 1 });
    expect(rooms.calls.sort()).toEqual(["pages:book-room2:book-room2-p1", "wipe:book-room1"]);
    expect(await outbox()).toEqual([]);
    expect(log.entries.find((e) => e.event === "retention.rule.completed" && e.fields.rule === "book-rooms")).toMatchObject({ fields: { deleted: 2 } });
  });

  it("a family on legal hold keeps its room; a room failure fails the sweep and keeps the row", async () => {
    rooms.calls = [];
    await bookWithPages("fam-room3", "book-room3", true);
    await exec("DELETE FROM book WHERE id = ?", "book-room3");
    await createRetentionHandler([bookRoomsRule])(job, { env: env(), log: memoryLogger(), attempt: 1 });
    expect(rooms.calls).toEqual([]);
    expect(await outbox()).toEqual([{ book_id: "book-room3", page_id: null }]);

    await exec("UPDATE family SET legal_hold = 0 WHERE id = ?", "fam-room3");
    rooms.fail = true;
    await expect(createRetentionHandler([bookRoomsRule])(job, { env: env(), log: memoryLogger(), attempt: 1 })).rejects.toBeInstanceOf(RetentionRuleFailedError);
    expect(await outbox()).toEqual([{ book_id: "book-room3", page_id: null }]);
    rooms.fail = false;
    await createRetentionHandler([bookRoomsRule])(job, { env: env(), log: memoryLogger(), attempt: 2 });
    expect(await outbox()).toEqual([]);
  });

  it("denied: the rule's function as the backup job, or as a parent of another family, wipes nothing", async () => {
    const { createDatabase } = await import("@storybook-studio/db/access");
    const { purgeDeletedBookRooms } = await import("@storybook-studio/db/access/book-room");
    const { bookRoomPurger } = await import("./retention");
    rooms.calls = [];
    await bookWithPages("fam-room4", "book-room4");
    await exec("DELETE FROM book WHERE id = ?", "book-room4");
    const database = createDatabase(db as never);
    await exec("INSERT INTO family (id, legal_hold, created_at, updated_at) VALUES (?, 0, 0, 0)", "fam-other-room");
    await expect(purgeDeletedBookRooms({ db: database, actor: { kind: "system", job: "backup" } }, bookRoomPurger(env()))).rejects.toMatchObject({ reason: "system_not_allowed" });
    await expect(
      purgeDeletedBookRooms({ db: database, actor: { kind: "parent", parentUserId: "parent-z", familyId: "fam-other-room", grownUpPinVerified: true } }, bookRoomPurger(env())),
    ).rejects.toMatchObject({ reason: "system_only" });
    expect(rooms.calls).toEqual([]);
    expect(await outbox()).toEqual([{ book_id: "book-room4", page_id: null }]);
  });
});

describe("retention sweep: parents' contacts at Plunk (SS-180)", () => {
  async function rows(sql: string, ...values: unknown[]) {
    return (await db.prepare(sql).bind(...values).all()).results;
  }

  /** A fake Plunk project holding contacts for these addresses: GET /contacts?search= and DELETE /contacts/:id only. Never reaches Plunk. */
  function fakePlunkContacts(addresses: string[], fail = false) {
    const store = new Map(addresses.map((a, i) => [`contact-${i}`, a]));
    const calls: string[] = [];
    const fetch = async (url: string, init: RequestInit) => {
      const u = new URL(url);
      calls.push(`${init.method ?? "GET"} ${u.pathname}`);
      if ((init.headers as Record<string, string>).Authorization !== `Bearer ${plunkKey}`) throw new Error("no key");
      if (fail) return new Response(JSON.stringify({ success: false, error: { code: "INTERNAL_SERVER_ERROR" } }), { status: 503 });
      if (init.method === "GET" && u.pathname === "/contacts") {
        const search = (u.searchParams.get("search") ?? "").toLowerCase();
        const data = [...store].filter(([, email]) => email.includes(search)).map(([id, email]) => ({ id, email }));
        return new Response(JSON.stringify({ data, total: data.length, cursor: null, hasMore: false }), { status: 200 });
      }
      const m = /^\/contacts\/(.+)$/.exec(u.pathname);
      if (init.method === "DELETE" && m) return store.delete(m[1] ?? "") ? new Response(null, { status: 204 }) : new Response("{}", { status: 404 });
      throw new Error(`unexpected Plunk path ${u.pathname}`);
    };
    return { fetch, store, calls };
  }

  async function contactRow(email: string, lastEmailedDaysAgo: number, deleteRequested = false) {
    await exec(
      "INSERT INTO email_contact (id, email, provider, last_emailed_at, delete_requested_at, attempts) VALUES (?, ?, 'plunk', ?, ?, 0)",
      crypto.randomUUID(),
      email,
      Date.now() - lastEmailedDaysAgo * day,
      deleteRequested ? Date.now() : null,
    );
  }

  async function parentWith(email: string, fam: string, held = false) {
    await exec("INSERT INTO family (id, legal_hold, created_at, updated_at) VALUES (?, ?, ?, ?)", fam, held ? 1 : 0, Date.now(), Date.now());
    await exec(
      "INSERT INTO parent_user (id, family_id, role, name, email, email_verified, created_at, updated_at) VALUES (?, ?, 'owner', 'Synthetic Parent', ?, 1, ?, ?)",
      `parent-${fam}`,
      fam,
      email,
      Date.now(),
      Date.now(),
    );
  }

  it("is in the sweep, after the deletions that mark contacts, and enforces the parent record row", () => {
    const names = retentionRules.map((r) => r.name);
    expect(names.indexOf("email-contacts")).toBeGreaterThan(names.indexOf("account-deletions"));
    expect(retentionRules.find((r) => r.name === "email-contacts")?.enforces).toEqual(["parent_email_contacts"]);
  });

  it("allowed: a deleted account's, an orphaned and a 24-month idle contact are deleted at Plunk; an active one stays; counts only in the logs", async () => {
    await parentWith("active-plunk@example.test", "fam-plunk-active");
    await parentWith("idle-plunk@example.test", "fam-plunk-idle");
    await contactRow("closed-plunk@example.test", 1, true);
    await contactRow("orphan-plunk@example.test", 1);
    await contactRow("idle-plunk@example.test", 731);
    await contactRow("active-plunk@example.test", 1);
    const plunk = fakePlunkContacts(["closed-plunk@example.test", "orphan-plunk@example.test", "idle-plunk@example.test", "active-plunk@example.test"]);
    const log = memoryLogger();
    await createRetentionHandler([createEmailContactsRule((e) => contactDeleterFor(e, plunk.fetch))])(job, { env: plunkEnv(), log, attempt: 1 });
    expect([...plunk.store.values()]).toEqual(["active-plunk@example.test"]);
    expect(await rows("SELECT email FROM email_contact WHERE email LIKE '%-plunk@example.test'")).toEqual([{ email: "active-plunk@example.test" }]);
    expect(log.entries.find((e) => e.event === "retention.rule.completed")).toMatchObject({ fields: { rule: "email-contacts", deleted: 3 } });
    expect(JSON.stringify(log.entries)).not.toMatch(/example\.test/);
    expect(plunk.calls.filter((c) => c.startsWith("DELETE"))).toHaveLength(3);
  });

  it("a Plunk outage fails the sweep (retry, then the DLQ alert) and keeps the row for the next try", async () => {
    await contactRow("outage-plunk@example.test", 1);
    const log = memoryLogger();
    const down = fakePlunkContacts(["outage-plunk@example.test"], true);
    await expect(createRetentionHandler([createEmailContactsRule((e) => contactDeleterFor(e, down.fetch))])(job, { env: plunkEnv(), log, attempt: 1 })).rejects.toBeInstanceOf(RetentionRuleFailedError);
    expect(log.entries.find((e) => e.event === "retention.rule.failed")).toMatchObject({ level: "error", fields: { rule: "email-contacts", error: "EmailContactDeleteFailedError", alert: true } });
    expect(await rows("SELECT attempts, last_error_code FROM email_contact WHERE email = 'outage-plunk@example.test'")).toEqual([{ attempts: 1, last_error_code: "INTERNAL_SERVER_ERROR" }]);
    expect(JSON.stringify(log.entries)).not.toMatch(/example\.test/);

    const up = fakePlunkContacts(["outage-plunk@example.test"]);
    await createRetentionHandler([createEmailContactsRule((e) => contactDeleterFor(e, up.fetch))])(job, { env: plunkEnv(), log: memoryLogger(), attempt: 2 });
    expect(await rows("SELECT email FROM email_contact WHERE email = 'outage-plunk@example.test'")).toEqual([]);
  });

  it("contacts due with Plunk switched off fail the sweep; a half-set key fails it too", async () => {
    await contactRow("off-plunk@example.test", 1);
    await expect(createRetentionHandler([createEmailContactsRule()])(job, { env: env(), log: memoryLogger(), attempt: 1 })).rejects.toBeInstanceOf(RetentionRuleFailedError);
    const half = { ...env(), PLUNK_SECRET_KEY: plunkKey };
    await expect(createRetentionHandler([createEmailContactsRule()])(job, { env: half, log: memoryLogger(), attempt: 1 })).rejects.toBeInstanceOf(RetentionRuleFailedError);
    expect(await rows("SELECT email FROM email_contact WHERE email = 'off-plunk@example.test'")).toHaveLength(1);
    await exec("DELETE FROM email_contact WHERE email = 'off-plunk@example.test'");
  });

  it("cross-family: a held family's parent keeps their contact; another family's idle contact goes", async () => {
    await parentWith("held-plunk@example.test", "fam-plunk-held", true);
    await parentWith("free-plunk@example.test", "fam-plunk-free");
    await contactRow("held-plunk@example.test", 800);
    await contactRow("free-plunk@example.test", 800);
    const plunk = fakePlunkContacts(["held-plunk@example.test", "free-plunk@example.test"]);
    const log = memoryLogger();
    await createRetentionHandler([createEmailContactsRule((e) => contactDeleterFor(e, plunk.fetch))])(job, { env: plunkEnv(), log, attempt: 1 });
    expect([...plunk.store.values()]).toEqual(["held-plunk@example.test"]);
    expect(log.entries.find((e) => e.event === "retention.rule.held")).toMatchObject({ level: "warn", fields: { rule: "email-contacts", held: 1 } });
    await exec("DELETE FROM email_contact WHERE email = 'held-plunk@example.test'");
  });

  it("denied: run as the backup job or a parent, nothing is deleted", async () => {
    await contactRow("denied-plunk@example.test", 1);
    const { createDatabase, deleteEmailContacts } = await import("@storybook-studio/db/access");
    const plunk = fakePlunkContacts(["denied-plunk@example.test"]);
    const deleter = contactDeleterFor(plunkEnv(), plunk.fetch);
    await expect(deleteEmailContacts({ db: createDatabase(db as never), actor: { kind: "system", job: "backup" } }, deleter)).rejects.toMatchObject({ reason: "system_not_allowed" });
    await expect(deleteEmailContacts({ db: createDatabase(db as never), actor: { kind: "parent", parentUserId: "parent-fam-plunk-free", familyId: "fam-plunk-free", grownUpPinVerified: true } }, deleter)).rejects.toMatchObject({ reason: "system_only" });
    expect(plunk.calls).toEqual([]);
    await createRetentionHandler([createEmailContactsRule((e) => contactDeleterFor(e, plunk.fetch))])(job, { env: plunkEnv(), log: memoryLogger(), attempt: 1 });
    expect(plunk.store.size).toBe(0);
  });

  it("a Plunk send records its recipient in email_contact first (the warning emails), so its contact can be deleted later", async () => {
    const { mailerFor } = await import("../email");
    await parentWith("Warned-Plunk@Example.test", "fam-plunk-warned");
    // Remove any other family's waiting warnings so only this one is sent.
    await exec("UPDATE retention_warning SET emailed_at = ? WHERE emailed_at IS NULL", Date.now());
    await exec(
      "INSERT INTO retention_warning (id, family_id, book_id, kind, stage, recorded_at, deletes_after, emailed_at) VALUES ('warn-plunk', 'fam-plunk-warned', NULL, 'inactive_account', 'account_60_days', ?, ?, NULL)",
      Date.now(),
      Date.now() + 60 * day,
    );
    const up = fakePlunk();
    await createRetentionHandler([createRetentionWarningEmailRule((e) => mailerFor(e, up.fetch))])(job, { env: plunkEnv(), log: memoryLogger(), attempt: 1 });
    expect(up.sent.map((b) => b.to)).toEqual(["Warned-Plunk@Example.test"]);
    expect(await rows("SELECT email, provider, delete_requested_at FROM email_contact WHERE email = 'warned-plunk@example.test'")).toEqual([
      { email: "warned-plunk@example.test", provider: "plunk", delete_requested_at: null },
    ]);
  });
});
