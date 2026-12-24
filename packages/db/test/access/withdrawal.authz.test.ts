import type { Actor, SystemActor } from "@storybook-studio/policy";
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  AccessDeniedError,
  DeletionOnHoldError,
  deleteChildProfile,
  exportChildData,
  getChildDataOverview,
  purgeDeletedMedia,
  purgeWithdrawnChildData,
  recordParentalConsent,
  revokeParentalConsent,
  sendWithdrawalReminders,
  type AccessContext,
  type Database,
  type EmailSender,
  type MediaBucket,
  type OutgoingEmail,
  type VpcVerifier,
} from "../../src/access";
import { asset, auditLog, book, childProfile, contributor, family, mediaDeletion, page, parentUser, storyPlan, withdrawalDeletion } from "../../src/schema";
import { localD1 } from "./d1";
import { actors, grant, ids, parent, seed } from "./seed";

// Authorization tests for the deletion after a consent withdrawal (SS-66),
// against a local D1 and a local R2: the withdrawal schedules it, a new
// consent cancels it, the retention job sends the day-1 and day-23 reminders
// (fail safe without an email sender) and deletes all the family's child data
// on day 30, unless the family is on legal hold or gave consent again; the
// export; and a legal hold stopping a parent's own deletion. Allowed, denied
// and cross-family cases. Synthetic data only.

let db: Database;
let bucket: MediaBucket;
let dispose: () => Promise<void>;

const as = (actor: Actor): AccessContext => ({ db, actor });
const retentionJob: SystemActor = { kind: "system", job: "retention" };
const backupJob: SystemActor = { kind: "system", job: "backup" };
const day = 86_400_000;
const verifier: VpcVerifier = { method: "local_test", verify: async () => ({ verified: true }) };
const objectKey = (n: number) => `media/00000000-0000-4000-9000-${String(n).padStart(12, "0")}`;

/** A family with one child, a book of theirs with a page and a drawing in R2. */
async function familyWithChild(n: number) {
  const fam = `fam-w${n}`;
  const par = parent(`parent-w${n}`, fam, true);
  const kid = `kid-w${n}`;
  const bk = `book-w${n}`;
  const k = objectKey(n);
  await db.insert(family).values({ id: fam });
  await db.insert(parentUser).values({ id: par.parentUserId, familyId: fam, name: `Parent W${n}`, email: `parent-w${n}@example.test`, emailVerified: true });
  await grant(db, fam, ["vpc"], par.parentUserId);
  await db.insert(childProfile).values({ id: kid, familyId: fam, nickname: `Kiddo W${n}`, ageBand: "5-8", avatar: "avatar-fox", pinHash: "hash:synthetic" });
  await db.insert(book).values({ id: bk, familyId: fam, title: "Synthetic withdrawal book", mode: "kid" });
  await db.insert(contributor).values({ id: `c-w${n}`, bookId: bk, childProfileId: kid, role: "writer" });
  await db.insert(asset).values({ id: `a-w${n}`, familyId: fam, bookId: bk, kind: "drawing", status: "ready", r2Key: k, contentType: "image/png", createdByChildProfileId: kid });
  await db.insert(page).values({ id: `p-w${n}`, bookId: bk, position: 0, text: `Synthetic words ${n}`, writerContributorId: `c-w${n}`, drawingAssetId: `a-w${n}` });
  await bucket.put(k, new Uint8Array([1]).buffer, { httpMetadata: { contentType: "image/png" }, onlyIf: { etagDoesNotMatch: "*" } });
  return { fam, par, kid, bk, key: k };
}

function outbox(): EmailSender & { readonly sent: OutgoingEmail[] } {
  const sent: OutgoingEmail[] = [];
  return { sent, send: async (m) => void sent.push(m) };
}

async function scheduleRow(fam: string) {
  const [row] = await db.select().from(withdrawalDeletion).where(eq(withdrawalDeletion.familyId, fam));
  return row;
}

beforeAll(async () => {
  ({ db, bucket, dispose } = await localD1());
  await seed(db);
});

afterAll(async () => {
  await dispose();
});

describe("withdrawing consent schedules the deletion", () => {
  it("writes one scheduled row 30 days out, with an audit row, in the withdrawal's batch", async () => {
    const w = await familyWithChild(1);
    const before = Date.now();
    const status = await revokeParentalConsent(as(w.par), w.fam);
    const row = await scheduleRow(w.fam);
    expect(row).toMatchObject({ status: "scheduled", firstReminderAt: null, finalReminderAt: null });
    expect(row!.deleteAfter.getTime() - row!.withdrawnAt.getTime()).toBe(30 * day);
    expect(row!.withdrawnAt.getTime()).toBeGreaterThanOrEqual(before);
    expect(status.pendingDeletion).toEqual(row!.deleteAfter);
    const audits = await db.select().from(auditLog).where(and(eq(auditLog.familyId, w.fam), eq(auditLog.action, "child_data.deletion_scheduled")));
    expect(audits).toHaveLength(1);

    // Withdrawing again (nothing granted) schedules nothing more.
    await revokeParentalConsent(as(w.par), w.fam);
    expect(await db.select().from(withdrawalDeletion).where(eq(withdrawalDeletion.familyId, w.fam))).toHaveLength(1);
    expect((await getChildDataOverview(as(w.par), w.fam)).scheduledDeletion).toEqual(row!.deleteAfter);
  });

  it("giving consent again cancels it, and the job then deletes nothing", async () => {
    const w = await familyWithChild(2);
    await revokeParentalConsent(as(w.par), w.fam);
    const status = await recordParentalConsent(as(w.par), w.fam, { verifier, submission: {}, noticeVersion: "notice-2" });
    expect(status.pendingDeletion).toBeNull();
    expect(await scheduleRow(w.fam)).toMatchObject({ status: "cancelled", cancelledAt: expect.any(Date) });
    expect(await db.select().from(auditLog).where(and(eq(auditLog.familyId, w.fam), eq(auditLog.action, "child_data.deletion_cancelled")))).toHaveLength(1);

    await purgeWithdrawnChildData(as(retentionJob), { bucket }, Date.now() + 31 * day);
    expect(await db.select().from(childProfile).where(eq(childProfile.id, w.kid))).toHaveLength(1);
    expect(await scheduleRow(w.fam)).toMatchObject({ status: "cancelled" });
  });

  it("denied: a parent without the grown-up PIN can't withdraw, so nothing is scheduled", async () => {
    const w = await familyWithChild(3);
    await expect(revokeParentalConsent(as({ ...w.par, grownUpPinVerified: false }), w.fam)).rejects.toThrow(AccessDeniedError);
    expect(await scheduleRow(w.fam)).toBeUndefined();
  });
});

describe("sendWithdrawalReminders", () => {
  it("sends the day-1 reminder, then the day-23 one, to the verified parents, without the child's name", async () => {
    const w = await familyWithChild(4);
    await revokeParentalConsent(as(w.par), w.fam);
    const withdrawnAt = (await scheduleRow(w.fam))!.withdrawnAt.getTime();
    const mail = outbox();
    const mine = () => mail.sent.filter((m) => m.to === "parent-w4@example.test");

    await sendWithdrawalReminders(as(retentionJob), mail, withdrawnAt + day / 2);
    expect(mine()).toHaveLength(0);
    await sendWithdrawalReminders(as(retentionJob), mail, withdrawnAt + day + 1);
    expect(mine()).toHaveLength(1);
    expect(mine()[0]?.subject).toMatch(/in 30 days/);
    // Not again the next night, nor before day 23.
    await sendWithdrawalReminders(as(retentionJob), mail, withdrawnAt + 10 * day);
    expect(mine()).toHaveLength(1);
    await sendWithdrawalReminders(as(retentionJob), mail, withdrawnAt + 23 * day + 1);
    expect(mine()).toHaveLength(2);
    expect(mine()[1]?.subject).toMatch(/One week left/);
    await sendWithdrawalReminders(as(retentionJob), mail, withdrawnAt + 24 * day);
    expect(mine()).toHaveLength(2);
    for (const m of mail.sent) expect(`${m.subject} ${m.text} ${m.html}`).not.toContain("Kiddo");
    expect(await scheduleRow(w.fam)).toMatchObject({ firstReminderAt: expect.any(Date), finalReminderAt: expect.any(Date) });
    const notices = await db.select().from(auditLog).where(and(eq(auditLog.familyId, w.fam), eq(auditLog.action, "child_data.deletion_notice_sent")));
    expect(notices.map((n) => n.metadata)).toEqual([
      { notice: "first", recipients: 1 },
      { notice: "final", recipients: 1 },
    ]);
  });

  it("fails safe without an email sender: nothing sent or marked, counted as skipped", async () => {
    const w = await familyWithChild(5);
    await revokeParentalConsent(as(w.par), w.fam);
    const at = (await scheduleRow(w.fam))!.withdrawnAt.getTime() + 2 * day;
    const result = await sendWithdrawalReminders(as(retentionJob), undefined, at);
    expect(result.skipped).toBeGreaterThanOrEqual(1);
    expect(await scheduleRow(w.fam)).toMatchObject({ firstReminderAt: null });
  });

  it("a send that throws is counted as failed and retried the next night", async () => {
    const w = await familyWithChild(6);
    await revokeParentalConsent(as(w.par), w.fam);
    const at = (await scheduleRow(w.fam))!.withdrawnAt.getTime() + 2 * day;
    const broken: EmailSender = { send: () => Promise.reject(new Error("synthetic outage")) };
    expect((await sendWithdrawalReminders(as(retentionJob), broken, at)).failed).toBeGreaterThanOrEqual(1);
    expect(await scheduleRow(w.fam)).toMatchObject({ firstReminderAt: null });
  });

  it("denied: the backup job, staff and parents can't send them", async () => {
    for (const actor of [backupJob, { kind: "admin", staffId: "staff-1" } as const, actors.parentA]) {
      await expect(sendWithdrawalReminders(as(actor), outbox(), Date.now() + 2 * day)).rejects.toThrow(AccessDeniedError);
    }
  });
});

describe("purgeWithdrawnChildData", () => {
  it("does nothing before day 30, then deletes all the family's child data, R2 objects included", async () => {
    const w = await familyWithChild(7);
    const other = await familyWithChild(8);
    await revokeParentalConsent(as(w.par), w.fam);
    const row = (await scheduleRow(w.fam))!;

    await purgeWithdrawnChildData(as(retentionJob), { bucket }, row.deleteAfter.getTime() - 1);
    expect(await db.select().from(childProfile).where(eq(childProfile.id, w.kid))).toHaveLength(1);
    expect(await scheduleRow(w.fam)).toMatchObject({ status: "scheduled" });

    const result = await purgeWithdrawnChildData(as(retentionJob), { bucket }, row.deleteAfter.getTime());
    expect(result.families).toBeGreaterThanOrEqual(1);
    expect(result.filesPending).toBe(0);
    expect(await db.select().from(childProfile).where(eq(childProfile.familyId, w.fam))).toHaveLength(0);
    expect(await db.select().from(book).where(eq(book.id, w.bk))).toHaveLength(0);
    expect(await db.select().from(asset).where(eq(asset.familyId, w.fam))).toHaveLength(0);
    expect(await bucket.get(w.key)).toBeNull();
    expect(await scheduleRow(w.fam)).toMatchObject({ status: "completed", completedAt: expect.any(Date) });
    // The parent account stays.
    expect(await db.select().from(parentUser).where(eq(parentUser.familyId, w.fam))).toHaveLength(1);
    const audits = (await db.select().from(auditLog).where(eq(auditLog.familyId, w.fam))).map((a) => [a.action, a.actorType]);
    expect(audits).toContainEqual(["child_data.deleted_after_withdrawal", "system"]);
    expect(audits).toContainEqual(["child_profile.deleted", "system"]);

    // Cross-family: the other family, still consenting, is untouched.
    expect(await db.select().from(childProfile).where(eq(childProfile.id, other.kid))).toHaveLength(1);
    expect(await bucket.get(other.key)).not.toBeNull();

    // The parent is told it's done (once), and running again deletes nothing more.
    const mail = outbox();
    expect((await sendWithdrawalReminders(as(retentionJob), mail, row.deleteAfter.getTime() + day)).sent).toBeGreaterThanOrEqual(1);
    expect(mail.sent.find((m) => m.to === "parent-w7@example.test")?.subject).toMatch(/We’ve deleted/);
    await purgeWithdrawnChildData(as(retentionJob), { bucket }, row.deleteAfter.getTime() + day);
    expect(await db.select().from(withdrawalDeletion).where(eq(withdrawalDeletion.familyId, w.fam))).toHaveLength(1);
  });

  it("if R2 fails, the deletion completes but the done email waits until the files are really gone", async () => {
    const w = await familyWithChild(15);
    await revokeParentalConsent(as(w.par), w.fam);
    const due = (await scheduleRow(w.fam))!.deleteAfter.getTime();
    const failing: MediaBucket = { get: (k) => bucket.get(k), put: (...a) => bucket.put(...a), delete: () => Promise.reject(new Error("synthetic R2 outage")) };
    const result = await purgeWithdrawnChildData(as(retentionJob), { bucket: failing }, due);
    expect(result.filesPending).toBeGreaterThanOrEqual(1);
    expect(await scheduleRow(w.fam)).toMatchObject({ status: "completed" });
    expect(await bucket.get(w.key)).not.toBeNull();

    const mail = outbox();
    const mine = () => mail.sent.filter((m) => m.to === "parent-w15@example.test");
    await sendWithdrawalReminders(as(retentionJob), mail, due + day);
    expect(mine()).toHaveLength(0);
    expect(await scheduleRow(w.fam)).toMatchObject({ doneNoticeAt: null });

    // The nightly media purge removes the files; then the done email goes out.
    await purgeDeletedMedia(as(retentionJob), bucket);
    expect(await bucket.get(w.key)).toBeNull();
    await sendWithdrawalReminders(as(retentionJob), mail, due + day);
    expect(mine().map((m) => m.subject)).toEqual([expect.stringMatching(/We’ve deleted/)]);
  });

  it("the done email also waits for files a parent's earlier child deletion left queued", async () => {
    const w = await familyWithChild(17);
    const failing: MediaBucket = { get: (k) => bucket.get(k), put: (...a) => bucket.put(...a), delete: () => Promise.reject(new Error("synthetic R2 outage")) };
    await revokeParentalConsent(as(w.par), w.fam);
    // During the 30 days the parent deletes the child themselves, and R2 fails.
    expect((await deleteChildProfile(as(w.par), { bucket: failing }, w.kid)).filesPending).toBe(1);
    const due = (await scheduleRow(w.fam))!.deleteAfter.getTime();
    await purgeWithdrawnChildData(as(retentionJob), { bucket }, due);
    expect(await scheduleRow(w.fam)).toMatchObject({ status: "completed" });

    const mail = outbox();
    const mine = () => mail.sent.filter((m) => m.to === "parent-w17@example.test" && /We’ve deleted/.test(m.subject));
    await sendWithdrawalReminders(as(retentionJob), mail, due + day);
    expect(mine()).toHaveLength(0);
    await purgeDeletedMedia(as(retentionJob), bucket);
    await sendWithdrawalReminders(as(retentionJob), mail, due + day);
    expect(mine()).toHaveLength(1);
  });

  it("a legal hold set after a failed R2 delete keeps the queued objects until it is lifted", async () => {
    const w = await familyWithChild(16);
    await revokeParentalConsent(as(w.par), w.fam);
    const due = (await scheduleRow(w.fam))!.deleteAfter.getTime();
    const failing: MediaBucket = { get: (k) => bucket.get(k), put: (...a) => bucket.put(...a), delete: () => Promise.reject(new Error("synthetic R2 outage")) };
    await purgeWithdrawnChildData(as(retentionJob), { bucket: failing }, due);
    expect(await db.select().from(mediaDeletion).where(eq(mediaDeletion.r2Key, w.key))).toEqual([expect.objectContaining({ familyId: w.fam })]);

    await db.update(family).set({ legalHold: true }).where(eq(family.id, w.fam));
    await purgeDeletedMedia(as(retentionJob), bucket);
    expect(await bucket.get(w.key)).not.toBeNull();
    expect(await db.select().from(mediaDeletion).where(eq(mediaDeletion.r2Key, w.key))).toHaveLength(1);

    await db.update(family).set({ legalHold: false }).where(eq(family.id, w.fam));
    await purgeDeletedMedia(as(retentionJob), bucket);
    expect(await bucket.get(w.key)).toBeNull();
  });

  it("a family on legal hold is kept and stays scheduled", async () => {
    const w = await familyWithChild(9);
    await revokeParentalConsent(as(w.par), w.fam);
    await db.update(family).set({ legalHold: true }).where(eq(family.id, w.fam));
    const due = (await scheduleRow(w.fam))!.deleteAfter.getTime();
    const result = await purgeWithdrawnChildData(as(retentionJob), { bucket }, due);
    expect(result.held).toBeGreaterThanOrEqual(1);
    expect(await db.select().from(childProfile).where(eq(childProfile.id, w.kid))).toHaveLength(1);
    expect(await bucket.get(w.key)).not.toBeNull();
    expect(await scheduleRow(w.fam)).toMatchObject({ status: "scheduled" });

    // Once the hold is lifted, the next run deletes.
    await db.update(family).set({ legalHold: false }).where(eq(family.id, w.fam));
    await purgeWithdrawnChildData(as(retentionJob), { bucket }, due);
    expect(await scheduleRow(w.fam)).toMatchObject({ status: "completed" });
    expect(await db.select().from(childProfile).where(eq(childProfile.id, w.kid))).toHaveLength(0);
  });

  it("a consent given between the job's check and its batch wins: nothing is deleted", async () => {
    const w = await familyWithChild(10);
    await revokeParentalConsent(as(w.par), w.fam);
    const due = (await scheduleRow(w.fam))!.deleteAfter.getTime();
    // Clear every family due before this one, so the next batch is this family's.
    await purgeWithdrawnChildData(as(retentionJob), { bucket }, due - 1);
    // Re-grant VPC with a raw row (no cancel) right before the job's batch runs.
    let done = false;
    const racing = new Proxy(db, {
      get(target, prop, receiver) {
        if (prop !== "batch") return Reflect.get(target, prop, receiver) as unknown;
        return async (statements: Parameters<Database["batch"]>[0]) => {
          if (!done) {
            done = true;
            await grant(db, w.fam, ["vpc"], w.par.parentUserId);
          }
          return target.batch(statements);
        };
      },
    });
    await purgeWithdrawnChildData({ db: racing, actor: retentionJob }, { bucket }, due);
    expect(done).toBe(true);
    expect(await scheduleRow(w.fam)).toMatchObject({ status: "scheduled" });
    expect(await db.select().from(childProfile).where(eq(childProfile.id, w.kid))).toHaveLength(1);
    expect(await bucket.get(w.key)).not.toBeNull();
  });

  it("denied: the backup job, staff and a parent with the PIN can't run it", async () => {
    const w = await familyWithChild(11);
    await revokeParentalConsent(as(w.par), w.fam);
    const due = (await scheduleRow(w.fam))!.deleteAfter.getTime();
    for (const actor of [backupJob, { kind: "admin", staffId: "staff-1" } as const, w.par]) {
      await expect(purgeWithdrawnChildData(as(actor), { bucket }, due)).rejects.toThrow(AccessDeniedError);
    }
    expect(await db.select().from(childProfile).where(eq(childProfile.id, w.kid))).toHaveLength(1);
  });
});

describe("exportChildData", () => {
  it("allowed during the 30 days: the parent with the PIN downloads each child's profile, words and file list", async () => {
    const w = await familyWithChild(12);
    await revokeParentalConsent(as(w.par), w.fam);
    const data = await exportChildData(as(w.par), w.fam);
    expect(data).toMatchObject({ format: "storybook-studio-child-data", version: 1, scheduledDeletion: expect.any(String) });
    expect(data.children).toHaveLength(1);
    const kid = data.children[0]!;
    expect(kid.profile).toEqual({ id: w.kid, nickname: "Kiddo W12", ageBand: "5-8", avatar: "avatar-fox", aiLevel: "off" });
    expect(kid.books[0]?.pages).toEqual([{ position: 0, layout: "picture_top", text: "Synthetic words 12", hasDrawing: true }]);
    expect(kid.files).toHaveLength(1);
    expect(JSON.stringify(data)).not.toContain("hash:synthetic");
    const [audit] = await db.select().from(auditLog).where(and(eq(auditLog.familyId, w.fam), eq(auditLog.action, "child_data.exported")));
    expect(audit?.metadata).toEqual({ children: 1 });
  });

  it("only the child's own pages: a co-author's or parent's page in the same book isn't exported as the child's", async () => {
    const data = await exportChildData(as({ ...actors.parentA, grownUpPinVerified: true }), ids.famA);
    const kid = data.children.find((c) => c.profile.id === ids.childA)!;
    expect(kid.books.find((b) => b.id === ids.bookA)?.pages.map((p) => p.text)).toEqual(["Synthetic child text"]);
  });

  it("includes each book's story plan, answers as entered, and null where there's none", async () => {
    const answers = { hero: { kind: "typed", text: " Pip teh dragon " } };
    const pageIdeas = { offered: null, chosen: ["Pip wakes up. What is for breakfast?"] };
    await db.insert(storyPlan).values({ bookId: ids.bookA, structure: "junior_spine", answers, pageIdeas });
    try {
      const data = await exportChildData(as({ ...actors.parentA, grownUpPinVerified: true }), ids.famA);
      const kid = data.children.find((c) => c.profile.id === ids.childA)!;
      expect(kid.books.find((b) => b.id === ids.bookA)?.storyPlan).toEqual({ structure: "junior_spine", answers, aiPageIdeas: pageIdeas });
      const sibling = data.children.find((c) => c.profile.id === ids.siblingA)!;
      expect(sibling.books.every((b) => b.storyPlan === null)).toBe(true);
    } finally {
      await db.delete(storyPlan).where(eq(storyPlan.bookId, ids.bookA));
    }
  });

  it("denied: without the grown-up PIN, and for a child", async () => {
    await expect(exportChildData(as(actors.parentA), ids.famA)).rejects.toMatchObject({ reason: "grown_up_pin_required" });
    await expect(exportChildData(as(actors.childA), ids.famA)).rejects.toThrow(AccessDeniedError);
  });

  it("cross-family: another family's parent with the PIN gets nothing", async () => {
    await expect(exportChildData(as({ ...actors.parentC, grownUpPinVerified: true }), ids.famA)).rejects.toMatchObject({ reason: "outside_family" });
  });
});

describe("legal hold and a parent's own deletion", () => {
  it("refuses with DeletionOnHoldError and deletes nothing", async () => {
    const w = await familyWithChild(13);
    await db.update(family).set({ legalHold: true }).where(eq(family.id, w.fam));
    await expect(deleteChildProfile(as(w.par), { bucket }, w.kid)).rejects.toBeInstanceOf(DeletionOnHoldError);
    expect(await db.select().from(childProfile).where(eq(childProfile.id, w.kid))).toHaveLength(1);
    expect(await bucket.get(w.key)).not.toBeNull();
  });

  it("a hold set between the check and the batch still stops it", async () => {
    const w = await familyWithChild(14);
    let done = false;
    const racing = new Proxy(db, {
      get(target, prop, receiver) {
        if (prop !== "batch") return Reflect.get(target, prop, receiver) as unknown;
        return async (statements: Parameters<Database["batch"]>[0]) => {
          if (!done) {
            done = true;
            await db.update(family).set({ legalHold: true }).where(eq(family.id, w.fam));
          }
          return target.batch(statements);
        };
      },
    });
    await expect(deleteChildProfile({ db: racing, actor: w.par }, { bucket }, w.kid)).rejects.toBeInstanceOf(DeletionOnHoldError);
    expect(await db.select().from(childProfile).where(eq(childProfile.id, w.kid))).toHaveLength(1);
  });
});
