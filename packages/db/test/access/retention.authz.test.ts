import { minimumWarningDays, retentionPeriods, type Actor, type SystemActor } from "@storybook-studio/policy";
import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  AccessDeniedError,
  checkDeletionWindow,
  keepDraft,
  listRetentionNotices,
  purgeExpiredSessions,
  purgeInactiveAccounts,
  purgeNarrationOff,
  purgeRawUploads,
  purgeResolvedModerationFlags,
  purgeUntouchedDrafts,
  recordRetentionWarnings,
  sendRetentionWarningEmails,
  type AccessContext,
  type Database,
  type EmailSender,
  type MediaBucket,
  type OutgoingEmail,
} from "../../src/access";
import {
  asset,
  auditLog,
  authSession,
  authVerification,
  book,
  childProfile,
  childSession,
  childSignInAttempt,
  contributor,
  family,
  grownUpAttempt,
  mediaDeletion,
  moderationFlag,
  page,
  parentUser,
  retentionWarning,
} from "../../src/schema";
import { localD1 } from "./d1";
import { grant, parent, revoke } from "./seed";

// Authorization and behaviour tests for the retention schedule's jobs
// (SS-115), on a local D1 and a local R2 (Miniflare, in memory). The
// retention job is allowed; the backup job and parents are denied; one
// family's deletion never touches another family's data; a legal hold
// pauses every deletion; and nothing is deleted before its warning has been
// recorded for `minimumWarningDays`. Time is passed in (`now`), never waited
// for. Synthetic data only.

let db: Database;
let bucket: MediaBucket;
let dispose: () => Promise<void>;

const as = (actor: Actor): AccessContext => ({ db, actor });
const retentionJob: SystemActor = { kind: "system", job: "retention" };
const backupJob: SystemActor = { kind: "system", job: "backup" };
const job = () => as(retentionJob);
const day = 86_400_000;
const t0 = Date.parse("2030-01-01T00:00:00.000Z");
let keyN = 0;
const nextKey = () => `media/00000000-0000-4000-a000-${String(++keyN).padStart(12, "0")}`;

async function put(key: string) {
  await bucket.put(key, new Uint8Array([1]).buffer, { httpMetadata: { contentType: "image/png" }, onlyIf: { etagDoesNotMatch: "*" } });
}

/** A family with one parent (signed in at `signedInAt`) and one child, with VPC. */
async function makeFamily(tag: string, signedInAt: number) {
  const fam = `fam-${tag}`;
  const par = parent(`parent-${tag}`, fam, true);
  const kid = `kid-${tag}`;
  await db.insert(family).values({ id: fam, createdAt: new Date(signedInAt) });
  await db.insert(parentUser).values({
    id: par.parentUserId,
    familyId: fam,
    name: `Parent ${tag}`,
    email: `parent-${tag}@example.test`,
    emailVerified: true,
    createdAt: new Date(signedInAt),
    lastSignedInAt: new Date(signedInAt),
  });
  await grant(db, fam, ["vpc", "narration"], par.parentUserId);
  await db.insert(childProfile).values({ id: kid, familyId: fam, nickname: `Kiddo ${tag}`, ageBand: "5-8", avatar: "avatar-fox", pinHash: "hash:synthetic" });
  return { fam, par, kid };
}

/** A draft book by the child, last edited at `editedAt`, with a drawing in R2. */
async function makeDraft(tag: string, fam: string, kid: string, editedAt: number) {
  const bk = `book-${tag}`;
  const key = nextKey();
  await db.insert(book).values({ id: bk, familyId: fam, title: `Synthetic draft ${tag}`, mode: "kid", lastEditedAt: new Date(editedAt) });
  await db.insert(contributor).values({ id: `c-${tag}`, bookId: bk, childProfileId: kid, role: "writer" });
  await db.insert(asset).values({ id: `a-${tag}`, familyId: fam, bookId: bk, kind: "drawing", status: "ready", r2Key: key, contentType: "image/png", createdByChildProfileId: kid });
  await db.insert(page).values({ id: `p-${tag}`, bookId: bk, position: 0, text: "Synthetic words", writerContributorId: `c-${tag}`, drawingAssetId: `a-${tag}` });
  await put(key);
  return { bk, key };
}

async function exists(table: typeof book | typeof childProfile | typeof asset, id: string): Promise<boolean> {
  const rows = await db.select({ id: table.id }).from(table).where(eq(table.id, id));
  return rows.length > 0;
}

function outbox(): EmailSender & { readonly sent: OutgoingEmail[] } {
  const sent: OutgoingEmail[] = [];
  return { sent, send: async (m) => void sent.push(m) };
}

// A fresh database per test, so one test's families never count in another's.
beforeEach(async () => {
  ({ db, bucket, dispose } = await localD1());
}, 60_000);

afterEach(async () => {
  await dispose();
});

describe("untouched drafts: warned at 11 months, deleted at 12 (SS-115)", () => {
  it("allowed: warns, refuses to delete before the warning is old enough, then deletes the book and its files", async () => {
    const a = await makeFamily("d1", t0);
    const other = await makeFamily("d1x", t0);
    const draft = await makeDraft("d1", a.fam, a.kid, t0);
    const fresh = await makeDraft("d1fresh", other.fam, other.kid, t0 + 300 * day);

    // Day 300: nothing is due.
    expect(await recordRetentionWarnings(job(), t0 + 300 * day)).toMatchObject({ drafts: 0 });
    // 11 months: one warning, for family A's draft only.
    const warnAt = t0 + retentionPeriods.untouchedDraftWarningDays * day;
    expect(await recordRetentionWarnings(job(), warnAt)).toMatchObject({ drafts: 1 });
    // Idempotent: the next night records nothing new.
    expect(await recordRetentionWarnings(job(), warnAt + day)).toMatchObject({ drafts: 0 });
    const [warning] = await db.select().from(retentionWarning).where(eq(retentionWarning.bookId, draft.bk));
    expect(warning?.deletesAfter.getTime()).toBe(t0 + retentionPeriods.untouchedDraftDays * day);

    // 12 months is reached, but if the warning was late it still waits for the minimum warning period.
    await db.update(retentionWarning).set({ recordedAt: new Date(t0 + 360 * day) }).where(eq(retentionWarning.bookId, draft.bk));
    expect(await purgeUntouchedDrafts(job(), bucket, t0 + 366 * day)).toMatchObject({ deleted: 0 });
    expect(await exists(book, draft.bk)).toBe(true);

    const due = t0 + (360 + minimumWarningDays) * day;
    expect(await purgeUntouchedDrafts(job(), bucket, due)).toMatchObject({ deleted: 1, held: 0, filesPending: 0 });
    expect(await exists(book, draft.bk)).toBe(false);
    expect(await exists(asset, `a-d1`)).toBe(false);
    expect(await bucket.get(draft.key)).toBeNull();
    expect(await db.select().from(retentionWarning).where(eq(retentionWarning.bookId, draft.bk))).toEqual([]);
    const audit = await db.select().from(auditLog).where(eq(auditLog.action, "book.deleted_untouched"));
    expect(audit).toEqual([expect.objectContaining({ familyId: a.fam, resourceId: draft.bk, actorId: "job:retention", metadata: { files: 1 } })]);
    // Cross-family: the other family's recent draft is untouched. The child profile stays.
    expect(await exists(book, fresh.bk)).toBe(true);
    expect(await exists(childProfile, a.kid)).toBe(true);
    // Idempotent: running again deletes nothing more.
    expect(await purgeUntouchedDrafts(job(), bucket, due + day)).toMatchObject({ deleted: 0 });
  });

  it("an edit after the warning makes it stale: no deletion, and the warning is cleared", async () => {
    const a = await makeFamily("d2", t0);
    const draft = await makeDraft("d2", a.fam, a.kid, t0);
    const warnAt = t0 + retentionPeriods.untouchedDraftWarningDays * day;
    await recordRetentionWarnings(job(), warnAt);
    await db.update(book).set({ lastEditedAt: new Date(warnAt + day) }).where(eq(book.id, draft.bk));
    expect(await purgeUntouchedDrafts(job(), bucket, t0 + 400 * day)).toMatchObject({ deleted: 0 });
    expect(await exists(book, draft.bk)).toBe(true);
    const result = await recordRetentionWarnings(job(), warnAt + 2 * day);
    expect(result.stale).toBeGreaterThanOrEqual(1);
    expect(await db.select().from(retentionWarning).where(eq(retentionWarning.bookId, draft.bk))).toEqual([]);
  });

  it("a book that isn't a draft is never warned or deleted", async () => {
    const a = await makeFamily("d3", t0);
    const done = await makeDraft("d3", a.fam, a.kid, t0);
    await db.update(book).set({ status: "approved" }).where(eq(book.id, done.bk));
    expect(await recordRetentionWarnings(job(), t0 + 500 * day)).toMatchObject({ drafts: 0 });
    expect(await purgeUntouchedDrafts(job(), bucket, t0 + 800 * day)).toMatchObject({ deleted: 0 });
    expect(await exists(book, done.bk)).toBe(true);
  });

  it("legal hold: no warning, no deletion, counted as held", async () => {
    const a = await makeFamily("d4", t0);
    const draft = await makeDraft("d4", a.fam, a.kid, t0);
    await recordRetentionWarnings(job(), t0 + retentionPeriods.untouchedDraftWarningDays * day);
    await db.update(family).set({ legalHold: true }).where(eq(family.id, a.fam));
    const result = await purgeUntouchedDrafts(job(), bucket, t0 + 400 * day);
    expect(result.held).toBeGreaterThanOrEqual(1);
    expect(await exists(book, draft.bk)).toBe(true);
    await db.update(family).set({ legalHold: false }).where(eq(family.id, a.fam));
  });

  it("denied: the backup job and a parent can't run the rule, and nothing is deleted", async () => {
    const a = await makeFamily("d5", t0);
    const draft = await makeDraft("d5", a.fam, a.kid, t0);
    await recordRetentionWarnings(job(), t0 + retentionPeriods.untouchedDraftWarningDays * day);
    await expect(purgeUntouchedDrafts(as(backupJob), bucket, t0 + 400 * day)).rejects.toMatchObject({ reason: "system_not_allowed" });
    await expect(purgeUntouchedDrafts(as(a.par), bucket, t0 + 400 * day)).rejects.toMatchObject({ reason: "system_only" });
    // A new draft is due a warning: the parent can't record it.
    await makeDraft("d5b", a.fam, a.kid, t0 + 10 * day);
    await expect(recordRetentionWarnings(as(a.par), t0 + 400 * day)).rejects.toBeInstanceOf(AccessDeniedError);
    expect(await db.select().from(retentionWarning).where(eq(retentionWarning.bookId, "book-d5b"))).toEqual([]);
    expect(await exists(book, draft.bk)).toBe(true);
    // The retention job then deletes it.
    await purgeUntouchedDrafts(job(), bucket, t0 + 400 * day);
    expect(await exists(book, draft.bk)).toBe(false);
  });
});

describe("the parent dashboard notice and keeping a draft (SS-115)", () => {
  it("allowed: the family's parent sees their warned draft and can keep it", async () => {
    const a = await makeFamily("n1", t0);
    const draft = await makeDraft("n1", a.fam, a.kid, t0);
    await recordRetentionWarnings(job(), t0 + retentionPeriods.untouchedDraftWarningDays * day);
    const notices = await listRetentionNotices(as(a.par), a.fam);
    expect(notices).toEqual([{ bookId: draft.bk, title: "Synthetic draft n1", deletesAfter: new Date(t0 + retentionPeriods.untouchedDraftDays * day) }]);
    await keepDraft(as(a.par), draft.bk);
    expect(await listRetentionNotices(as(a.par), a.fam)).toEqual([]);
    expect(await purgeUntouchedDrafts(job(), bucket, t0 + 400 * day)).toMatchObject({ deleted: 0 });
    expect(await exists(book, draft.bk)).toBe(true);
  });

  it("denied and cross-family: another family's parent, a child and the retention job", async () => {
    const a = await makeFamily("n2", t0);
    const b = await makeFamily("n2b", t0);
    const draft = await makeDraft("n2", a.fam, a.kid, t0);
    await recordRetentionWarnings(job(), t0 + retentionPeriods.untouchedDraftWarningDays * day);
    await expect(listRetentionNotices(as(b.par), a.fam)).rejects.toMatchObject({ reason: "outside_family" });
    await expect(listRetentionNotices(as({ kind: "child", childProfileId: a.kid, familyId: a.fam, parentUserId: a.par.parentUserId }), a.fam)).rejects.toMatchObject({
      reason: "child_not_allowed",
    });
    await expect(listRetentionNotices(job(), a.fam)).rejects.toMatchObject({ reason: "system_not_allowed" });
    await expect(keepDraft(as(b.par), draft.bk)).rejects.toBeInstanceOf(AccessDeniedError);
    expect(await db.select().from(retentionWarning).where(eq(retentionWarning.bookId, draft.bk))).toHaveLength(1);
    // Family B's own list doesn't show family A's draft.
    expect(await listRetentionNotices(as(b.par), b.fam)).toEqual([]);
  });
});

describe("inactive accounts: warned at 60 and 30 days, cleared at 24 months (SS-115)", () => {
  it("allowed: warns, waits for the warning, then deletes the children's data and books but keeps the parent account", async () => {
    const a = await makeFamily("i1", t0);
    const active = await makeFamily("i1x", t0 + 700 * day);
    const draft = await makeDraft("i1", a.fam, a.kid, t0);
    await makeDraft("i1x", active.fam, active.kid, t0);
    // Keep the draft out of the draft rule: it's approved, so only the account rule applies.
    await db.update(book).set({ status: "approved" }).where(eq(book.id, draft.bk));

    const sixty = t0 + (retentionPeriods.inactiveAccountDays - 60) * day;
    expect(await recordRetentionWarnings(job(), sixty)).toMatchObject({ accounts: 1 });
    const thirty = t0 + (retentionPeriods.inactiveAccountDays - 30) * day;
    expect(await recordRetentionWarnings(job(), thirty)).toMatchObject({ accounts: 1 });
    const stages = await db.select({ stage: retentionWarning.stage }).from(retentionWarning).where(eq(retentionWarning.familyId, a.fam));
    expect(stages.map((s) => s.stage).sort()).toEqual(["account_30_days", "account_60_days"]);

    // 24 months: the family is due and warned 60 days ago.
    const due = t0 + retentionPeriods.inactiveAccountDays * day;
    const result = await purgeInactiveAccounts(job(), bucket, due);
    expect(result).toMatchObject({ families: 1, deleted: 1, held: 0, filesPending: 0 });
    expect(await exists(childProfile, a.kid)).toBe(false);
    expect(await exists(book, draft.bk)).toBe(false);
    expect(await bucket.get(draft.key)).toBeNull();
    expect(await db.select().from(parentUser).where(eq(parentUser.familyId, a.fam))).toHaveLength(1);
    expect(await db.select().from(retentionWarning).where(eq(retentionWarning.familyId, a.fam))).toEqual([]);
    expect(await db.select().from(auditLog).where(eq(auditLog.action, "child_data.deleted_inactive"))).toEqual([
      expect.objectContaining({ familyId: a.fam, metadata: { children: 1, books: 1 } }),
    ]);
    // Cross-family: the active family keeps everything.
    expect(await exists(childProfile, active.kid)).toBe(true);
    expect(await exists(book, "book-i1x")).toBe(true);
    // Idempotent.
    expect(await purgeInactiveAccounts(job(), bucket, due + day)).toMatchObject({ families: 0 });
  });

  it("a grown-up sign-in after the warning cancels it: no deletion, warning cleared", async () => {
    const a = await makeFamily("i2", t0);
    await recordRetentionWarnings(job(), t0 + (retentionPeriods.inactiveAccountDays - 45) * day);
    await db.update(parentUser).set({ lastSignedInAt: new Date(t0 + (retentionPeriods.inactiveAccountDays - 10) * day) }).where(eq(parentUser.familyId, a.fam));
    expect(await purgeInactiveAccounts(job(), bucket, t0 + (retentionPeriods.inactiveAccountDays + 5) * day)).toMatchObject({ families: 0 });
    expect(await exists(childProfile, a.kid)).toBe(true);
    await recordRetentionWarnings(job(), t0 + (retentionPeriods.inactiveAccountDays + 6) * day);
    expect(await db.select().from(retentionWarning).where(eq(retentionWarning.familyId, a.fam))).toEqual([]);
  });

  it("never deletes without a warning recorded at least the minimum warning period before", async () => {
    const a = await makeFamily("i3", t0);
    // First seen long after 24 months (the job was down): warned now, deleted no sooner than 30 days later.
    const late = t0 + 900 * day;
    expect(await purgeInactiveAccounts(job(), bucket, late)).toMatchObject({ families: 0 });
    await recordRetentionWarnings(job(), late);
    const [warning] = await db.select().from(retentionWarning).where(eq(retentionWarning.familyId, a.fam));
    expect(warning).toMatchObject({ stage: "account_30_days", deletesAfter: new Date(late + minimumWarningDays * day) });
    expect(await purgeInactiveAccounts(job(), bucket, late + (minimumWarningDays - 1) * day)).toMatchObject({ families: 0 });
    expect(await exists(childProfile, a.kid)).toBe(true);
    expect(await purgeInactiveAccounts(job(), bucket, late + minimumWarningDays * day)).toMatchObject({ families: 1 });
    expect(await exists(childProfile, a.kid)).toBe(false);
  });

  it("a late final warning moves the deletion back to the date it promised (Codex P2)", async () => {
    const a = await makeFamily("i5", t0);
    // 60-day warning on time (day 670); the 30-day one recorded late, on day 720.
    await recordRetentionWarnings(job(), t0 + 670 * day);
    await recordRetentionWarnings(job(), t0 + 720 * day);
    const [final] = await db.select().from(retentionWarning).where(eq(retentionWarning.stage, "account_30_days"));
    expect(final?.deletesAfter).toEqual(new Date(t0 + 750 * day));
    expect(await purgeInactiveAccounts(job(), bucket, t0 + 730 * day)).toMatchObject({ families: 0 });
    expect(await exists(childProfile, a.kid)).toBe(true);
    expect(await purgeInactiveAccounts(job(), bucket, t0 + 750 * day)).toMatchObject({ families: 1 });
  });

  it("a long queue moves forward: families already warned at the due stage don't take the night's places (Codex P2)", async () => {
    const a = await makeFamily("i6a", t0);
    const b = await makeFamily("i6b", t0 + day);
    const night = t0 + 675 * day;
    expect(await recordRetentionWarnings(job(), night, 1)).toMatchObject({ accounts: 1 });
    expect(await recordRetentionWarnings(job(), night + day, 1)).toMatchObject({ accounts: 1 });
    const warned = await db.select({ familyId: retentionWarning.familyId }).from(retentionWarning);
    expect(warned.map((w) => w.familyId).sort()).toEqual([a.fam, b.fam].sort());
  });

  it("the session sweep keeps the sign-in an expiring session proves, so a legacy parent isn't counted inactive (Codex P1)", async () => {
    // An account created long ago (over 24 months), whose only sign-in evidence is a recent session.
    const a = await makeFamily("i7", Date.now() - 1000 * day);
    // A parent from before last_signed_in_at, who signed in recently: the session is the only evidence.
    await db.update(parentUser).set({ lastSignedInAt: null }).where(eq(parentUser.familyId, a.fam));
    const recent = Date.now() - 40 * day;
    await db.insert(authSession).values({ id: "sess-i7", parentUserId: a.par.parentUserId, token: "tok-i7-synthetic", expiresAt: new Date(Date.now() - day), createdAt: new Date(recent) });
    await purgeExpiredSessions(job(), Date.now());
    const [row] = await db.select({ at: parentUser.lastSignedInAt }).from(parentUser).where(eq(parentUser.familyId, a.fam));
    expect(row?.at).toEqual(new Date(recent));
    expect(await recordRetentionWarnings(job(), Date.now())).toMatchObject({ accounts: 0 });
  });

  it("denied: the backup job and a parent; legal hold pauses it", async () => {
    const a = await makeFamily("i4", t0);
    await recordRetentionWarnings(job(), t0 + (retentionPeriods.inactiveAccountDays - 60) * day);
    const due = t0 + retentionPeriods.inactiveAccountDays * day;
    await expect(purgeInactiveAccounts(as(backupJob), bucket, due)).rejects.toMatchObject({ reason: "system_not_allowed" });
    await expect(purgeInactiveAccounts(as(a.par), bucket, due)).rejects.toMatchObject({ reason: "system_only" });
    await db.update(family).set({ legalHold: true }).where(eq(family.id, a.fam));
    expect((await purgeInactiveAccounts(job(), bucket, due)).held).toBeGreaterThanOrEqual(1);
    expect(await exists(childProfile, a.kid)).toBe(true);
    await db.update(family).set({ legalHold: false }).where(eq(family.id, a.fam));
    expect(await purgeInactiveAccounts(job(), bucket, due)).toMatchObject({ families: 1 });
  });
});

describe("the warning outbox (SS-115)", () => {
  it("fail safe without a sender: nothing sent or marked; with one, each verified parent gets it once", async () => {
    const a = await makeFamily("o1", t0);
    await makeDraft("o1", a.fam, a.kid, t0);
    await recordRetentionWarnings(job(), t0 + retentionPeriods.untouchedDraftWarningDays * day);
    expect(await sendRetentionWarningEmails(job(), undefined)).toEqual({ sent: 0, skipped: 1, failed: 0 });
    const failing: EmailSender = { send: async () => Promise.reject(new Error("synthetic outage")) };
    expect(await sendRetentionWarningEmails(job(), failing)).toEqual({ sent: 0, skipped: 0, failed: 1 });
    const box = outbox();
    expect(await sendRetentionWarningEmails(job(), box)).toEqual({ sent: 1, skipped: 0, failed: 0 });
    expect(box.sent).toEqual([expect.objectContaining({ to: "parent-o1@example.test", subject: "A Storybook Studio draft will be deleted soon" })]);
    // No title or child name in the email.
    expect(JSON.stringify(box.sent)).not.toMatch(/Synthetic draft|Kiddo/);
    expect(await sendRetentionWarningEmails(job(), box)).toEqual({ sent: 0, skipped: 0, failed: 0 });
  });

  it("denied: a parent can't run the outbox", async () => {
    const a = await makeFamily("o2", t0);
    await makeDraft("o2", a.fam, a.kid, t0);
    await recordRetentionWarnings(job(), t0 + retentionPeriods.untouchedDraftWarningDays * day);
    await expect(sendRetentionWarningEmails(as(a.par), outbox())).rejects.toMatchObject({ reason: "system_only" });
    await expect(sendRetentionWarningEmails(as(backupJob), outbox())).rejects.toMatchObject({ reason: "system_not_allowed" });
  });
});

describe("raw uploads (SS-115)", () => {
  it("allowed: deletes processed uploads after delete_after and unprocessed ones after 7 days, rows and R2", async () => {
    const a = await makeFamily("u1", t0);
    const b = await makeFamily("u1b", t0);
    const processed = nextKey();
    const unprocessed = nextKey();
    const recent = nextKey();
    const otherFamily = nextKey();
    for (const k of [processed, unprocessed, recent, otherFamily]) await put(k);
    const now = t0 + 10 * day;
    await db.insert(asset).values([
      { id: "up-1", familyId: a.fam, kind: "upload", r2Key: processed, contentType: "image/jpeg", deleteAfter: new Date(now - 1), createdAt: new Date(now - day) },
      { id: "up-2", familyId: a.fam, kind: "upload", r2Key: unprocessed, contentType: "image/jpeg", createdAt: new Date(now - 8 * day) },
      { id: "up-3", familyId: a.fam, kind: "upload", r2Key: recent, contentType: "image/jpeg", createdAt: new Date(now - day) },
      { id: "up-4", familyId: b.fam, kind: "upload", r2Key: otherFamily, contentType: "image/jpeg", deleteAfter: new Date(now + day) },
    ]);
    expect(await purgeRawUploads(job(), bucket, now)).toMatchObject({ deleted: 2, filesPending: 0 });
    expect(await exists(asset, "up-1")).toBe(false);
    expect(await exists(asset, "up-2")).toBe(false);
    expect(await bucket.get(processed)).toBeNull();
    expect(await bucket.get(unprocessed)).toBeNull();
    // Not due yet, in this family or another.
    expect(await exists(asset, "up-3")).toBe(true);
    expect(await exists(asset, "up-4")).toBe(true);
    expect(await purgeRawUploads(job(), bucket, now)).toMatchObject({ deleted: 0 });
  });

  it("denied: the backup job; an R2 failure leaves the key queued for the deleted-media rule", async () => {
    const a = await makeFamily("u2", t0);
    const k = nextKey();
    await put(k);
    await db.insert(asset).values({ id: "up-5", familyId: a.fam, kind: "upload", r2Key: k, contentType: "image/jpeg", deleteAfter: new Date(t0) });
    await expect(purgeRawUploads(as(backupJob), bucket, t0 + day)).rejects.toMatchObject({ reason: "system_not_allowed" });
    const broken: MediaBucket = { ...bucket, get: (key) => bucket.get(key), put: (...args) => bucket.put(...args), delete: () => Promise.reject(new Error("synthetic R2 outage")) };
    expect(await purgeRawUploads(job(), broken, t0 + day)).toMatchObject({ deleted: 1, filesPending: 1 });
    expect(await db.select().from(mediaDeletion).where(eq(mediaDeletion.r2Key, k))).toHaveLength(1);
  });
});

describe("narration after the toggle goes off (SS-115)", () => {
  it("allowed only once narration is off; other families' recordings stay", async () => {
    const a = await makeFamily("nar1", t0);
    const b = await makeFamily("nar1b", t0);
    const ka = nextKey();
    const kb = nextKey();
    await put(ka);
    await put(kb);
    await db.insert(asset).values([
      { id: "nar-a", familyId: a.fam, kind: "narration", r2Key: ka, contentType: "audio/webm" },
      { id: "nar-b", familyId: b.fam, kind: "narration", r2Key: kb, contentType: "audio/webm" },
    ]);
    // Both still have narration on: nothing goes.
    expect(await purgeNarrationOff(job(), bucket)).toMatchObject({ deleted: 0 });
    await revoke(db, a.fam, "narration", a.par.parentUserId);
    await expect(purgeNarrationOff(as(a.par), bucket)).rejects.toMatchObject({ reason: "system_only" });
    expect(await purgeNarrationOff(job(), bucket)).toMatchObject({ deleted: 1, filesPending: 0 });
    expect(await exists(asset, "nar-a")).toBe(false);
    expect(await bucket.get(ka)).toBeNull();
    expect(await exists(asset, "nar-b")).toBe(true);
  });
});

describe("resolved moderation flags (SS-115)", () => {
  it("deletes flags resolved over 12 months ago and never-resolved ones over 24 months old; keeps the rest; denied to others", async () => {
    const a = await makeFamily("m1", t0);
    const now = t0 + 400 * day;
    await db.insert(moderationFlag).values([
      { id: "flag-old", familyId: a.fam, source: "text_filter", category: "profanity", status: "resolved", resolvedAt: new Date(now - 366 * day) },
      { id: "flag-recent", familyId: a.fam, source: "text_filter", category: "profanity", status: "dismissed", resolvedAt: new Date(now - 10 * day) },
      { id: "flag-open", familyId: a.fam, source: "text_filter", category: "profanity", status: "open", createdAt: new Date(now - 700 * day) },
      // Backstop: never resolved, raised over 24 months ago.
      { id: "flag-stale-open", familyId: a.fam, source: "text_filter", category: "profanity", status: "open", createdAt: new Date(now - 731 * day) },
    ]);
    await expect(purgeResolvedModerationFlags(as(backupJob), now)).rejects.toMatchObject({ reason: "system_not_allowed" });
    expect(await purgeResolvedModerationFlags(job(), now)).toMatchObject({ deleted: 2 });
    const left = await db.select({ id: moderationFlag.id }).from(moderationFlag).where(eq(moderationFlag.familyId, a.fam));
    expect(left.map((r) => r.id).sort()).toEqual(["flag-open", "flag-recent"]);
  });

  it("legal hold keeps even a stale unresolved flag, and another family's flags are untouched", async () => {
    const a = await makeFamily("m2", t0);
    const b = await makeFamily("m2b", t0);
    const now = t0 + 900 * day;
    await db.insert(moderationFlag).values([
      { id: "flag-held", familyId: a.fam, source: "user_report", category: "profanity", status: "open", createdAt: new Date(t0) },
      { id: "flag-b-new", familyId: b.fam, source: "user_report", category: "profanity", status: "open", createdAt: new Date(now - day) },
    ]);
    await db.update(family).set({ legalHold: true }).where(eq(family.id, a.fam));
    expect(await purgeResolvedModerationFlags(job(), now)).toMatchObject({ deleted: 0, held: 1 });
    const left = await db.select({ id: moderationFlag.id }).from(moderationFlag);
    expect(left.map((r) => r.id).sort()).toEqual(["flag-b-new", "flag-held"]);
  });
});

describe("expired sign-in records (SS-115, SS-64)", () => {
  it("allowed: deletes expired parent sessions (with their kid-mode sessions), old attempts and tokens; keeps live ones", async () => {
    const a = await makeFamily("s1", t0);
    const now = Date.now();
    await db.insert(authSession).values([
      { id: "sess-old", parentUserId: a.par.parentUserId, token: "tok-old-synthetic", expiresAt: new Date(now - 1) },
      { id: "sess-live", parentUserId: a.par.parentUserId, token: "tok-live-synthetic", expiresAt: new Date(now + day) },
    ]);
    await db.insert(childSession).values([
      { id: "ks-old", authSessionId: "sess-old", familyId: a.fam },
      { id: "ks-live", authSessionId: "sess-live", familyId: a.fam },
    ]);
    await db.insert(childSignInAttempt).values([
      { id: "att-old", childProfileId: a.kid, createdAt: new Date(now - 16 * 60_000) },
      { id: "att-new", childProfileId: a.kid, createdAt: new Date(now - 60_000) },
    ]);
    await db.insert(grownUpAttempt).values({ id: "gua-old", parentUserId: a.par.parentUserId, kind: "pin", createdAt: new Date(now - 16 * 60_000) });
    await db.insert(authVerification).values({ id: "ver-old", identifier: "synthetic", value: "synthetic", expiresAt: new Date(now - 1) });

    await expect(purgeExpiredSessions(as(a.par), now)).rejects.toMatchObject({ reason: "system_only" });
    await expect(purgeExpiredSessions(as(backupJob), now)).rejects.toMatchObject({ reason: "system_not_allowed" });
    expect(await purgeExpiredSessions(job(), now)).toMatchObject({ authSessions: 1, childSessions: 1, verifications: 1, childSignInAttempts: 1, grownUpAttempts: 1 });
    expect((await db.select({ id: authSession.id }).from(authSession)).map((r) => r.id)).toContain("sess-live");
    expect((await db.select({ id: childSession.id }).from(childSession)).map((r) => r.id)).toEqual(["ks-live"]);
    expect((await db.select({ id: childSignInAttempt.id }).from(childSignInAttempt)).map((r) => r.id)).toEqual(["att-new"]);
    expect(await purgeExpiredSessions(job(), now)).toMatchObject({ authSessions: 0, childSignInAttempts: 0 });
  });
});

describe("the deletion window (SS-115)", () => {
  it("counts queued files past the 7-day target, leaving out families on legal hold; denied to others", async () => {
    await db.delete(mediaDeletion);
    const now = Date.now();
    const a = await makeFamily("w1", t0);
    await db.insert(mediaDeletion).values([
      { r2Key: nextKey(), requestId: "req-old", requestedAt: new Date(now - 8 * day), familyId: a.fam },
      { r2Key: nextKey(), requestId: "req-new", requestedAt: new Date(now - day), familyId: a.fam },
    ]);
    expect(await checkDeletionWindow(job(), now)).toEqual({ queued: 2, overdue: 1 });
    await db.update(family).set({ legalHold: true }).where(eq(family.id, a.fam));
    expect(await checkDeletionWindow(job(), now)).toEqual({ queued: 2, overdue: 0 });
    await expect(checkDeletionWindow(as(a.par), now)).rejects.toMatchObject({ reason: "system_only" });
    await db.update(family).set({ legalHold: false }).where(eq(family.id, a.fam));
    await db.delete(mediaDeletion);
  });
});
