import { daysToMs, legalHoldRecordDays, type Actor, type AdminActor, type SystemActor } from "@storybook-studio/policy";
import { and, eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  AccessDeniedError,
  clearLegalHold,
  DeletionOnHoldError,
  deleteChildProfile,
  expireLegalHolds,
  exportChildData,
  getFamilyLegalHolds,
  InvalidInputError,
  LegalHoldRefusedError,
  listActiveLegalHolds,
  purgeLegalHoldRecords,
  purgeRawUploads,
  setLegalHold,
  type AccessContext,
  type Database,
  type MediaBucket,
} from "../../src/access";
import { asset, auditLog, childProfile, family, legalHold, legalHoldEvent, parentUser } from "../../src/schema";
import { localD1 } from "./d1";
import { child, grant, parent } from "./seed";

// Legal holds (SS-167), on a local D1 and R2 (Miniflare, in memory). Staff
// set, extend, clear and read holds; parents, children, other families and
// jobs are denied; every change writes one audit event; the retention job
// ends expired holds, and the deletions they paused resume. Time is passed in
// (`now`). Synthetic data only.

let db: Database;
let bucket: MediaBucket;
let dispose: () => Promise<void>;

const as = (actor: Actor): AccessContext => ({ db, actor });
const staff: AdminActor = { kind: "admin", staffId: "staff-synthetic-1" };
const otherStaff: AdminActor = { kind: "admin", staffId: "staff-synthetic-2" };
const retentionJob: SystemActor = { kind: "system", job: "retention" };
const backupJob: SystemActor = { kind: "system", job: "backup" };
const day = 86_400_000;
const t0 = Date.parse("2030-01-01T00:00:00.000Z");
let keyN = 0;
const nextKey = () => `media/00000000-0000-4000-b000-${String(++keyN).padStart(12, "0")}`;

async function makeFamily(tag: string) {
  const fam = `fam-${tag}`;
  const par = parent(`parent-${tag}`, fam, true);
  const kid = `kid-${tag}`;
  await db.insert(family).values({ id: fam });
  await db.insert(parentUser).values({ id: par.parentUserId, familyId: fam, name: `Parent ${tag}`, email: `parent-${tag}@example.test`, emailVerified: true });
  await grant(db, fam, ["vpc"], par.parentUserId);
  await db.insert(childProfile).values({ id: kid, familyId: fam, nickname: `Kiddo ${tag}`, ageBand: "5-8", avatar: "avatar-fox", pinHash: "hash:synthetic" });
  return { fam, par, kid, kidActor: child(kid, fam, par.parentUserId) };
}

async function flag(familyId: string): Promise<boolean | undefined> {
  const [row] = await db.select({ held: family.legalHold }).from(family).where(eq(family.id, familyId));
  return row?.held;
}

async function events(familyId: string) {
  return db.select().from(legalHoldEvent).where(eq(legalHoldEvent.familyId, familyId));
}

beforeEach(async () => {
  ({ db, bucket, dispose } = await localD1());
}, 60_000);

afterEach(async () => {
  await dispose();
});

describe("setLegalHold", () => {
  it("allowed: staff put a family on hold with the code's default expiry, and one audit event records it", async () => {
    const a = await makeFamily("s1");
    const b = await makeFamily("s1b");
    const change = await setLegalHold(as(staff), { familyId: a.fam, reasonCode: "ncmec_report" }, t0);
    expect(change.kind).toBe("set");
    expect(change.hold).toMatchObject({ familyId: a.fam, reasonCode: "ncmec_report", setBy: staff.staffId });
    expect(change.hold.expiresAt.getTime()).toBe(t0 + 365 * day);
    expect(await flag(a.fam)).toBe(true);
    // Another family is untouched.
    expect(await flag(b.fam)).toBe(false);

    const rows = await events(a.fam);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      kind: "set",
      actorType: "staff",
      actorId: staff.staffId,
      reasonCode: "ncmec_report",
      previousExpiresAt: null,
      familyHeldBefore: false,
      familyHeldAfter: true,
      clearReason: null,
    });
    expect(rows[0]?.expiresAt.getTime()).toBe(t0 + 365 * day);
    // Nothing about the hold goes to the family's audit log, which its parents may read.
    expect(await db.select().from(auditLog).where(eq(auditLog.familyId, a.fam))).toEqual([]);
  });

  it("allowed: an explicit expiry, and on a family that withdrew consent", async () => {
    const a = await makeFamily("s2");
    await db.insert(family).values({ id: "fam-no-consent" });
    const change = await setLegalHold(as(staff), { familyId: a.fam, reasonCode: "litigation", expiresAt: new Date(t0 + 30 * day) }, t0);
    expect(change.hold.expiresAt.getTime()).toBe(t0 + 30 * day);
    await setLegalHold(as(staff), { familyId: "fam-no-consent", reasonCode: "abuse_investigation" }, t0);
    expect(await flag("fam-no-consent")).toBe(true);
  });

  it("denied: the family's parent (with the PIN), its child, another family's parent and child, and both jobs; nothing changes", async () => {
    const a = await makeFamily("s3");
    const b = await makeFamily("s3b");
    const cases: [Actor, string][] = [
      [a.par, "staff_only"],
      [{ ...a.par, grownUpPinVerified: false }, "staff_only"],
      [a.kidActor, "staff_only"],
      [b.par, "staff_only"],
      [b.kidActor, "staff_only"],
      [retentionJob, "system_not_allowed"],
      [backupJob, "system_not_allowed"],
    ];
    for (const [actor, reason] of cases) {
      await expect(setLegalHold(as(actor), { familyId: a.fam, reasonCode: "litigation" }, t0)).rejects.toMatchObject({ name: "AccessDeniedError", reason });
    }
    expect(await flag(a.fam)).toBe(false);
    expect(await db.select().from(legalHold)).toEqual([]);
    expect(await db.select().from(legalHoldEvent)).toEqual([]);
    // Each denial is in the audit log with the attempted action and reason only.
    const denials = await db.select().from(auditLog).where(eq(auditLog.action, "authz.denied"));
    expect(denials.length).toBe(cases.length);
    expect(denials.every((d) => d.metadata?.attemptedAction === "legalHold.set")).toBe(true);
  });

  it("denied: a family that doesn't exist looks like any other denial (not_found)", async () => {
    await expect(setLegalHold(as(staff), { familyId: "fam-missing", reasonCode: "litigation" }, t0)).rejects.toMatchObject({ reason: "not_found" });
    expect(await db.select().from(legalHold)).toEqual([]);
  });

  it("refuses an unknown code, extra fields, an expiry before the legal minimum or over 2 years away", async () => {
    const a = await makeFamily("s4");
    await expect(setLegalHold(as(staff), { familyId: a.fam, reasonCode: "because" as never }, t0)).rejects.toBeInstanceOf(InvalidInputError);
    await expect(
      setLegalHold(as(staff), { familyId: a.fam, reasonCode: "litigation", note: "free text" } as never, t0),
    ).rejects.toBeInstanceOf(InvalidInputError);
    // 18 U.S.C. §2258A(h): at least 1 year after an NCMEC report.
    await expect(setLegalHold(as(staff), { familyId: a.fam, reasonCode: "ncmec_report", expiresAt: new Date(t0 + 364 * day) }, t0)).rejects.toMatchObject({
      reason: "expiry_too_soon",
    });
    // 18 U.S.C. §2703(f): at least 90 days after a preservation request.
    await expect(
      setLegalHold(as(staff), { familyId: a.fam, reasonCode: "law_enforcement_request", expiresAt: new Date(t0 + 89 * day) }, t0),
    ).rejects.toMatchObject({ reason: "expiry_too_soon" });
    await expect(setLegalHold(as(staff), { familyId: a.fam, reasonCode: "litigation", expiresAt: new Date(t0 + 731 * day) }, t0)).rejects.toMatchObject({
      reason: "expiry_too_far",
    });
    await expect(setLegalHold(as(staff), { familyId: a.fam, reasonCode: "litigation", expiresAt: new Date(Number.NaN) }, t0)).rejects.toBeInstanceOf(
      InvalidInputError,
    );
    expect(await flag(a.fam)).toBe(false);
    expect(await events(a.fam)).toEqual([]);
  });

  it("extends an active hold with the same code to a later expiry only, with the previous expiry in the audit event", async () => {
    const a = await makeFamily("s5");
    await setLegalHold(as(staff), { familyId: a.fam, reasonCode: "law_enforcement_request" }, t0);
    // A renewed §2703(f) request: another 90 days.
    const later = t0 + 180 * day;
    const change = await setLegalHold(as(otherStaff), { familyId: a.fam, reasonCode: "law_enforcement_request", expiresAt: new Date(later) }, t0 + 80 * day);
    expect(change.kind).toBe("extended");
    expect(change.hold.expiresAt.getTime()).toBe(later);
    expect(change.event).toMatchObject({ kind: "extended", actorId: otherStaff.staffId, familyHeldBefore: true, familyHeldAfter: true });
    expect(change.event.previousExpiresAt?.getTime()).toBe(t0 + 90 * day);
    // Shortening is refused (clear the hold instead).
    await expect(
      setLegalHold(as(staff), { familyId: a.fam, reasonCode: "law_enforcement_request", expiresAt: new Date(later - day) }, t0 + 81 * day),
    ).rejects.toMatchObject({ reason: "expiry_too_soon" });
    expect(await db.select().from(legalHold).where(eq(legalHold.familyId, a.fam))).toHaveLength(1);
    expect(await events(a.fam)).toHaveLength(2);
  });
});

describe("clearLegalHold", () => {
  it("allowed: staff end a hold; the flag goes off and the parent's deletion works again", async () => {
    const a = await makeFamily("c1");
    await setLegalHold(as(staff), { familyId: a.fam, reasonCode: "abuse_investigation" }, t0);
    await expect(deleteChildProfile(as(a.par), { bucket }, a.kid)).rejects.toBeInstanceOf(DeletionOnHoldError);

    const change = await clearLegalHold(as(staff), { familyId: a.fam, reasonCode: "abuse_investigation", clearReason: "matter_closed" }, t0 + day);
    expect(change.event).toMatchObject({ kind: "cleared", actorType: "staff", clearReason: "matter_closed", familyHeldBefore: true, familyHeldAfter: false });
    expect(await flag(a.fam)).toBe(false);
    const [row] = await db.select().from(legalHold).where(eq(legalHold.familyId, a.fam));
    expect(row).toMatchObject({ clearedBy: staff.staffId, clearReason: "matter_closed" });

    await deleteChildProfile(as(a.par), { bucket }, a.kid);
    expect(await db.select().from(childProfile).where(eq(childProfile.id, a.kid))).toEqual([]);
  });

  it("keeps the family held while another code's hold is active", async () => {
    const a = await makeFamily("c2");
    await setLegalHold(as(staff), { familyId: a.fam, reasonCode: "litigation" }, t0);
    await setLegalHold(as(staff), { familyId: a.fam, reasonCode: "abuse_investigation" }, t0);
    const change = await clearLegalHold(as(staff), { familyId: a.fam, reasonCode: "litigation", clearReason: "matter_closed" }, t0 + day);
    expect(change.event).toMatchObject({ familyHeldBefore: true, familyHeldAfter: true });
    expect(await flag(a.fam)).toBe(true);
    await expect(deleteChildProfile(as(a.par), { bucket }, a.kid)).rejects.toBeInstanceOf(DeletionOnHoldError);
  });

  it("an NCMEC hold ends within its year only when set in error", async () => {
    const a = await makeFamily("c3");
    await setLegalHold(as(staff), { familyId: a.fam, reasonCode: "ncmec_report" }, t0);
    for (const clearReason of ["matter_closed", "released_by_authority"] as const) {
      await expect(clearLegalHold(as(staff), { familyId: a.fam, reasonCode: "ncmec_report", clearReason }, t0 + 364 * day)).rejects.toMatchObject({
        reason: "too_early",
      });
    }
    expect(await flag(a.fam)).toBe(true);
    await clearLegalHold(as(staff), { familyId: a.fam, reasonCode: "ncmec_report", clearReason: "set_in_error" }, t0 + day);
    expect(await flag(a.fam)).toBe(false);

    // After the year, any staff reason ends it.
    await setLegalHold(as(staff), { familyId: a.fam, reasonCode: "ncmec_report", expiresAt: new Date(t0 + 700 * day) }, t0);
    await clearLegalHold(as(staff), { familyId: a.fam, reasonCode: "ncmec_report", clearReason: "matter_closed" }, t0 + 366 * day);
    expect(await flag(a.fam)).toBe(false);
  });

  it("refuses a code with no active hold, and 'expired' (only the job records that)", async () => {
    const a = await makeFamily("c4");
    await expect(clearLegalHold(as(staff), { familyId: a.fam, reasonCode: "litigation", clearReason: "matter_closed" }, t0)).rejects.toMatchObject({
      reason: "not_held",
    });
    await setLegalHold(as(staff), { familyId: a.fam, reasonCode: "litigation" }, t0);
    await expect(
      clearLegalHold(as(staff), { familyId: a.fam, reasonCode: "litigation", clearReason: "expired" as never }, t0),
    ).rejects.toBeInstanceOf(InvalidInputError);
    expect(await flag(a.fam)).toBe(true);
  });

  it("denied: the family's parent, its child, another family and both jobs can't lift a hold", async () => {
    const a = await makeFamily("c5");
    const b = await makeFamily("c5b");
    await setLegalHold(as(staff), { familyId: a.fam, reasonCode: "litigation" }, t0);
    for (const actor of [a.par, a.kidActor, b.par, b.kidActor, retentionJob, backupJob] as Actor[]) {
      await expect(clearLegalHold(as(actor), { familyId: a.fam, reasonCode: "litigation", clearReason: "set_in_error" }, t0)).rejects.toBeInstanceOf(
        AccessDeniedError,
      );
    }
    expect(await flag(a.fam)).toBe(true);
    expect(await events(a.fam)).toHaveLength(1);
  });
});

describe("races and stale holds (Codex review, PR #44)", () => {
  it("refuses to extend an expired, not yet swept hold to another past date", async () => {
    const a = await makeFamily("x1");
    await setLegalHold(as(staff), { familyId: a.fam, reasonCode: "litigation", expiresAt: new Date(t0 + 10 * day) }, t0);
    // Day 20: the hold expired on day 10, but the sweep hasn't run.
    await expect(
      setLegalHold(as(staff), { familyId: a.fam, reasonCode: "litigation", expiresAt: new Date(t0 + 15 * day) }, t0 + 20 * day),
    ).rejects.toMatchObject({ reason: "expiry_too_soon" });
    // A future date still extends it.
    const change = await setLegalHold(as(staff), { familyId: a.fam, reasonCode: "litigation", expiresAt: new Date(t0 + 60 * day) }, t0 + 20 * day);
    expect(change.kind).toBe("extended");
    expect(await expireLegalHolds(as(retentionJob), t0 + 21 * day)).toMatchObject({ expired: 0 });
    expect(await flag(a.fam)).toBe(true);
  });

  it("a clear racing an extension writes nothing and reports a conflict", async () => {
    const a = await makeFamily("x2");
    await setLegalHold(as(staff), { familyId: a.fam, reasonCode: "litigation" }, t0);
    // Another staff member extends the hold after clearLegalHold read it, just before its batch.
    const racing = new Proxy(db, {
      get(target, prop, receiver) {
        if (prop === "batch") {
          return async (statements: Parameters<Database["batch"]>[0]) => {
            await target.update(legalHold).set({ expiresAt: new Date(t0 + 500 * day) }).where(eq(legalHold.familyId, a.fam));
            return target.batch(statements);
          };
        }
        return Reflect.get(target, prop, receiver);
      },
    });
    await expect(
      clearLegalHold({ db: racing, actor: staff }, { familyId: a.fam, reasonCode: "litigation", clearReason: "matter_closed" }, t0 + day),
    ).rejects.toMatchObject({ reason: "conflict" });
    const [row] = await db.select().from(legalHold).where(eq(legalHold.familyId, a.fam));
    expect(row).toMatchObject({ clearedAt: null, clearReason: null });
    expect(await flag(a.fam)).toBe(true);
    expect((await events(a.fam)).map((e) => e.kind)).toEqual(["set"]);
  });
});

describe("reading holds", () => {
  it("allowed: staff see a family's active holds and history, and every active hold", async () => {
    const a = await makeFamily("r1");
    const b = await makeFamily("r1b");
    await setLegalHold(as(staff), { familyId: a.fam, reasonCode: "litigation" }, t0);
    await setLegalHold(as(staff), { familyId: b.fam, reasonCode: "ncmec_report" }, t0);
    await clearLegalHold(as(staff), { familyId: a.fam, reasonCode: "litigation", clearReason: "set_in_error" }, t0 + day);
    const holds = await getFamilyLegalHolds(as(staff), a.fam);
    expect(holds).toMatchObject({ familyId: a.fam, held: false, active: [] });
    expect(holds.history.map((e) => e.kind)).toEqual(["cleared", "set"]);
    const all = await listActiveLegalHolds(as(staff));
    expect(all.map((h) => h.familyId)).toEqual([b.fam]);
  });

  it("denied: parents and children never learn of a hold, in their own family or another", async () => {
    const a = await makeFamily("r2");
    const b = await makeFamily("r2b");
    await setLegalHold(as(staff), { familyId: a.fam, reasonCode: "ncmec_report" }, t0);
    for (const actor of [a.par, a.kidActor, b.par, b.kidActor] as Actor[]) {
      await expect(getFamilyLegalHolds(as(actor), a.fam)).rejects.toMatchObject({ reason: "staff_only" });
      await expect(listActiveLegalHolds(as(actor))).rejects.toMatchObject({ reason: "staff_only" });
    }
    await expect(listActiveLegalHolds(as(retentionJob))).rejects.toMatchObject({ reason: "system_not_allowed" });
    // The parent's own export says nothing about it.
    const exported = JSON.stringify(await exportChildData(as(a.par), a.fam));
    expect(exported).not.toMatch(/hold|ncmec|legal/i);
  });
});

describe("expireLegalHolds (the retention sweep)", () => {
  it("allowed: ends holds past their expiry, writes an 'expired' event each, and leaves the rest", async () => {
    const a = await makeFamily("e1");
    const b = await makeFamily("e1b");
    const c = await makeFamily("e1c");
    await setLegalHold(as(staff), { familyId: a.fam, reasonCode: "litigation", expiresAt: new Date(t0 + 10 * day) }, t0);
    await setLegalHold(as(staff), { familyId: b.fam, reasonCode: "litigation", expiresAt: new Date(t0 + 10 * day) }, t0);
    await setLegalHold(as(staff), { familyId: b.fam, reasonCode: "abuse_investigation" }, t0);
    await setLegalHold(as(staff), { familyId: c.fam, reasonCode: "litigation", expiresAt: new Date(t0 + 20 * day) }, t0);

    expect(await expireLegalHolds(as(retentionJob), t0 + 10 * day - 1)).toEqual({ expired: 0, released: 0, stillHeld: 0 });
    expect(await expireLegalHolds(as(retentionJob), t0 + 10 * day)).toEqual({ expired: 2, released: 1, stillHeld: 1 });
    expect(await flag(a.fam)).toBe(false);
    expect(await flag(b.fam)).toBe(true);
    expect(await flag(c.fam)).toBe(true);
    const [ev] = (await events(a.fam)).filter((e) => e.kind === "expired");
    expect(ev).toMatchObject({ actorType: "system", actorId: "job:retention", clearReason: "expired", familyHeldBefore: true, familyHeldAfter: false });
    const [bEv] = (await events(b.fam)).filter((e) => e.kind === "expired");
    expect(bEv).toMatchObject({ familyHeldAfter: true });
    // Running it again changes nothing.
    expect(await expireLegalHolds(as(retentionJob), t0 + 10 * day)).toEqual({ expired: 0, released: 0, stillHeld: 0 });
    expect((await events(a.fam)).length).toBe(2);
  });

  it("the deletions a hold paused resume once it expires", async () => {
    const a = await makeFamily("e2");
    const key = nextKey();
    await bucket.put(key, new Uint8Array([1]).buffer, { httpMetadata: { contentType: "image/jpeg" }, onlyIf: { etagDoesNotMatch: "*" } });
    await db.insert(asset).values({ id: "up-held", familyId: a.fam, kind: "upload", r2Key: key, contentType: "image/jpeg", deleteAfter: new Date(t0) });
    await setLegalHold(as(staff), { familyId: a.fam, reasonCode: "litigation", expiresAt: new Date(t0 + 5 * day) }, t0);

    expect(await purgeRawUploads(as(retentionJob), bucket, t0 + day)).toMatchObject({ deleted: 0, held: 1 });
    await expect(deleteChildProfile(as(a.par), { bucket }, a.kid)).rejects.toBeInstanceOf(DeletionOnHoldError);

    await expireLegalHolds(as(retentionJob), t0 + 5 * day);
    expect(await purgeRawUploads(as(retentionJob), bucket, t0 + 5 * day)).toMatchObject({ deleted: 1, held: 0 });
    expect(await bucket.get(key)).toBeNull();
    await deleteChildProfile(as(a.par), { bucket }, a.kid);
    expect(await db.select().from(childProfile).where(eq(childProfile.id, a.kid))).toEqual([]);
  });

  it("denied: staff, parents, children and the backup job can't expire holds", async () => {
    const a = await makeFamily("e3");
    await setLegalHold(as(staff), { familyId: a.fam, reasonCode: "litigation", expiresAt: new Date(t0 + day) }, t0);
    for (const [actor, reason] of [
      [staff, "system_only"],
      [a.par, "system_only"],
      [a.kidActor, "system_only"],
      [backupJob, "system_not_allowed"],
    ] as [Actor, string][]) {
      await expect(expireLegalHolds(as(actor), t0 + 2 * day)).rejects.toMatchObject({ reason });
    }
    expect(await flag(a.fam)).toBe(true);
  });
});

describe("purgeLegalHoldRecords", () => {
  it("allowed: deletes hold records and their events 3 years after the hold ended, and nothing newer", async () => {
    const a = await makeFamily("p1");
    const b = await makeFamily("p1b");
    await setLegalHold(as(staff), { familyId: a.fam, reasonCode: "litigation", expiresAt: new Date(t0 + day) }, t0);
    await setLegalHold(as(staff), { familyId: b.fam, reasonCode: "litigation", expiresAt: new Date(t0 + 100 * day) }, t0);
    await expireLegalHolds(as(retentionJob), t0 + day);
    await expireLegalHolds(as(retentionJob), t0 + 100 * day);
    const recordDays = daysToMs(legalHoldRecordDays);

    expect(await purgeLegalHoldRecords(as(retentionJob), t0 + day + recordDays - 1)).toBe(0);
    expect(await purgeLegalHoldRecords(as(retentionJob), t0 + day + recordDays)).toBe(1);
    expect(await db.select().from(legalHold).where(eq(legalHold.familyId, a.fam))).toEqual([]);
    expect(await events(a.fam)).toEqual([]);
    expect(await db.select().from(legalHold).where(eq(legalHold.familyId, b.fam))).toHaveLength(1);
    expect((await events(b.fam)).length).toBe(2);
  });

  it("never deletes an active hold, and ends one whose family row is gone once it expires", async () => {
    const a = await makeFamily("p2");
    await setLegalHold(as(staff), { familyId: a.fam, reasonCode: "litigation", expiresAt: new Date(t0 + day) }, t0);
    await setLegalHold(as(staff), { familyId: a.fam, reasonCode: "abuse_investigation" }, t0);
    expect(await purgeLegalHoldRecords(as(retentionJob), t0 + 10_000 * day)).toBe(0);
    expect(await db.select().from(legalHold).where(eq(legalHold.familyId, a.fam))).toHaveLength(2);

    // A family row deleted by hand (no app path deletes a held family): its hold must not stay active forever.
    await db.delete(family).where(eq(family.id, a.fam));
    await purgeLegalHoldRecords(as(retentionJob), t0 + 400 * day);
    const orphans = await db.select().from(legalHold);
    expect(orphans.every((h) => h.clearedAt !== null && h.clearReason === "expired")).toBe(true);
    expect(await purgeLegalHoldRecords(as(retentionJob), t0 + 400 * day + daysToMs(legalHoldRecordDays))).toBe(2);
  });

  it("denied: staff, parents and the backup job", async () => {
    const a = await makeFamily("p3");
    for (const [actor, reason] of [
      [staff, "system_only"],
      [a.par, "system_only"],
      [backupJob, "system_not_allowed"],
    ] as [Actor, string][]) {
      await expect(purgeLegalHoldRecords(as(actor), t0)).rejects.toMatchObject({ reason });
    }
    expect(await db.select().from(auditLog).where(and(eq(auditLog.action, "authz.denied")))).toHaveLength(3);
  });
});

it("refuses input that isn't a family ID", async () => {
  await expect(getFamilyLegalHolds(as(staff), "")).rejects.toBeInstanceOf(InvalidInputError);
  expect(LegalHoldRefusedError).toBeDefined();
});
