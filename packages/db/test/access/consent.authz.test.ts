import type { ParentActor } from "@storybook-studio/policy";
import { and, desc, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  AccessDeniedError,
  ConsentVerificationError,
  createBook,
  createChildProfile,
  getBook,
  getConsentStatus,
  InvalidInputError,
  listChildProfiles,
  listConsentHistory,
  listFamilyBooks,
  listMyChildBooks,
  recordParentalConsent,
  revokeParentalConsent,
  setSeparateConsent,
  type AccessContext,
  type Database,
  type VpcVerifier,
} from "../../src/access";
import { auditLog, book, childProfile, consentRecord, contributor, family, parentUser } from "../../src/schema";
import { localD1 } from "./d1";
import { actors, child, grant, ids, parent, seed } from "./seed";

// Authorization tests for the consent data-access functions (SS-61), against
// a local D1: allowed, denied and cross-family cases; the consent and audit
// rows each change writes; and that revoking consent halts child-data writes.
// Synthetic data only.

let db: Database;
let dispose: () => Promise<void>;

// A family of its own for the revocation tests, so they don't change the
// shared seed's consents.
const famR = "fam-r";
const parentR = parent("parent-r", famR, true);
const childR = child("child-r", famR, "parent-r");
const bookR = "book-r";

// Families of their own for the separate-consent toggles (SS-62): famS has
// VPC only and a book with an invited co-author (parent C); famT has no
// consent at all.
const famS = "fam-s";
const parentS = parent("parent-s", famS, true);
const childS = child("child-s", famS, "parent-s");
const bookS = "book-s";
const famT = "fam-t";
const parentT = parent("parent-t", famT, true);
// Two families for the race tests: a toggle change and a VPC withdrawal
// interleaving between one request's checks and its write.
const famU = "fam-u";
const parentU = parent("parent-u", famU, true);
const famV = "fam-v";
const parentV = parent("parent-v", famV, true);

/** The same parent with the grown-up PIN checked: changing consent needs it (SS-65). */
const withPin = (actor: ParentActor): ParentActor => ({ ...actor, grownUpPinVerified: true });

/**
 * A database whose next batch first lets `other` run to completion, as if a
 * concurrent request finished between this request's checks and its write.
 */
function racing(other: () => Promise<unknown>): Database {
  let done = false;
  return new Proxy(db, {
    get(target, prop, receiver) {
      if (prop !== "batch") return Reflect.get(target, prop, receiver) as unknown;
      return async (statements: Parameters<Database["batch"]>[0]) => {
        if (!done) {
          done = true;
          await other();
        }
        return target.batch(statements);
      };
    },
  });
}

beforeAll(async () => {
  ({ db, dispose } = await localD1());
  await seed(db);
  await db.insert(family).values({ id: famR });
  await db.insert(parentUser).values({ id: "parent-r", familyId: famR, name: "Parent R", email: "parent-r@example.test" });
  await grant(db, famR, ["vpc", "co_authors", "narration"], "parent-r");
  await db.insert(childProfile).values({ id: "child-r", familyId: famR, nickname: "Kid R", ageBand: "9-12", avatar: "avatar-owl", pinHash: "hash:synthetic" });
  await db.insert(book).values({ id: bookR, familyId: famR, title: "Synthetic Book R", mode: "kid" });

  await db.insert(family).values([{ id: famS }, { id: famT }, { id: famU }, { id: famV }]);
  await db.insert(parentUser).values([
    { id: "parent-s", familyId: famS, name: "Parent S", email: "parent-s@example.test" },
    { id: "parent-t", familyId: famT, name: "Parent T", email: "parent-t@example.test" },
    { id: "parent-u", familyId: famU, name: "Parent U", email: "parent-u@example.test" },
    { id: "parent-v", familyId: famV, name: "Parent V", email: "parent-v@example.test" },
  ]);
  await grant(db, famS, ["vpc"], "parent-s");
  await grant(db, famU, ["vpc"], "parent-u");
  await grant(db, famV, ["vpc"], "parent-v");
  await db.insert(childProfile).values({ id: "child-s", familyId: famS, nickname: "Kid S2", ageBand: "5-8", avatar: "avatar-fox", pinHash: "hash:synthetic" });
  await db.insert(book).values({ id: bookS, familyId: famS, title: "Synthetic Book S", mode: "co" });
  await db.insert(contributor).values({ id: "contrib-s-c", bookId: bookS, parentUserId: ids.parentC, role: "writer", invitedByParentUserId: "parent-s" });
});

afterAll(async () => {
  await dispose();
});

const as = (actor: AccessContext["actor"]): AccessContext => ({ db, actor });

function verifier(verified: boolean): VpcVerifier & { verify: ReturnType<typeof vi.fn> } {
  return { method: "local_test", verify: vi.fn(async () => ({ verified })) } as never;
}

async function rejection(run: () => Promise<unknown>): Promise<unknown> {
  return run().then(
    () => null,
    (e: unknown) => e,
  );
}

async function expectDenied(run: () => Promise<unknown>, reason: string) {
  const error = await rejection(run);
  expect(error).toBeInstanceOf(AccessDeniedError);
  expect((error as AccessDeniedError).reason).toBe(reason);
}

async function consentRows(familyId: string) {
  return db.select().from(consentRecord).where(eq(consentRecord.familyId, familyId));
}

async function auditRows(familyId: string, action: string) {
  return db
    .select()
    .from(auditLog)
    .where(and(eq(auditLog.familyId, familyId), eq(auditLog.action, action)))
    .orderBy(desc(auditLog.occurredAt));
}

describe("getConsentStatus", () => {
  it("allowed: a parent sees their family's VPC record (method, notice version, time)", async () => {
    const status = await getConsentStatus(as(actors.parentA), ids.famA);
    expect(status.vpc).toMatchObject({ method: "card_check", noticeVersion: "test-1" });
    expect(status.vpc?.recordedAt).toBeInstanceOf(Date);
    expect([...status.granted].sort()).toEqual(["co_authors", "vpc"]);
  });

  it("allowed: a family without consent has no VPC record", async () => {
    expect(await getConsentStatus(as(actors.parentN), ids.famNoConsent)).toEqual({ vpc: null, granted: [], pendingDeletion: null });
  });

  it("denied: a child can't read the consent record", async () => {
    await expectDenied(() => getConsentStatus(as(actors.childA), ids.famA), "child_not_allowed");
  });

  it("cross-family: another family's parent is refused", async () => {
    await expectDenied(() => getConsentStatus(as(actors.parentC), ids.famA), "outside_family");
  });
});

describe("listConsentHistory", () => {
  it("allowed: lists the family's grants and revocations, IDs and choices only", async () => {
    const history = await listConsentHistory(as(actors.parentA), ids.famA);
    expect(history.map((h) => h.purpose).sort()).toEqual(["co_authors", "vpc"]);
    expect(Object.keys(history[0] ?? {}).sort()).toEqual(["action", "id", "method", "noticeVersion", "purpose", "recordedAt"]);
  });

  it("denied: a child can't list it", async () => {
    await expectDenied(() => listConsentHistory(as(actors.childA), ids.famA), "child_not_allowed");
  });

  it("cross-family: another family's parent is refused", async () => {
    await expectDenied(() => listConsentHistory(as(actors.coAuthorB), ids.famA), "outside_family");
  });
});

describe("recordParentalConsent", () => {
  it("denied: before consent, the server refuses every child-data write for the family", async () => {
    const ctx = as(actors.parentN);
    const input = { nickname: "Kid N", ageBand: "5-8", avatar: "avatar-fox", pin: "2468", aiLevel: "off" } as const;
    await expectDenied(() => createChildProfile(ctx, ids.famNoConsent, input), "consent_required");
    await expectDenied(() => createBook(ctx, ids.famNoConsent, { title: "Synthetic", mode: "parent" }), "consent_required");
  });

  it("cross-family: a parent can't record consent for another family, and the verifier never runs", async () => {
    const check = verifier(true);
    await expectDenied(
      () => recordParentalConsent(as(actors.parentC), ids.famNoConsent, { verifier: check, submission: {}, noticeVersion: "notice-1" }),
      "outside_family",
    );
    expect(check.verify).not.toHaveBeenCalled();
    expect(await consentRows(ids.famNoConsent)).toEqual([]);
  });

  it("denied: a child can't record consent", async () => {
    await expectDenied(
      () => recordParentalConsent(as(actors.childA), ids.famA, { verifier: verifier(true), submission: {}, noticeVersion: "notice-1" }),
      "child_not_allowed",
    );
  });

  it("refuses a malformed notice version", async () => {
    const error = await rejection(() =>
      recordParentalConsent(as(withPin(actors.parentN)), ids.famNoConsent, { verifier: verifier(true), submission: {}, noticeVersion: "Not A Version!" }),
    );
    expect(error).toBeInstanceOf(InvalidInputError);
    expect(await consentRows(ids.famNoConsent)).toEqual([]);
  });

  it("records nothing when the verifier doesn't confirm the parent", async () => {
    const error = await rejection(() =>
      recordParentalConsent(as(withPin(actors.parentN)), ids.famNoConsent, { verifier: verifier(false), submission: {}, noticeVersion: "notice-1" }),
    );
    expect(error).toBeInstanceOf(ConsentVerificationError);
    expect(await consentRows(ids.famNoConsent)).toEqual([]);
    expect(await auditRows(ids.famNoConsent, "consent.granted")).toEqual([]);
  });

  it("allowed: records VPC with the verifier's method, the notice version and the time, and audits it", async () => {
    const check = verifier(true);
    const before = Date.now();
    const status = await recordParentalConsent(as(withPin(actors.parentN)), ids.famNoConsent, {
      verifier: check,
      submission: { synthetic: true },
      noticeVersion: "notice-1",
    });
    expect(check.verify).toHaveBeenCalledWith({ synthetic: true }, { familyId: ids.famNoConsent, parentUserId: ids.parentN });
    expect(status.vpc).toMatchObject({ method: "local_test", noticeVersion: "notice-1" });
    expect(status.granted).toEqual(["vpc"]);

    const rows = await consentRows(ids.famNoConsent);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      purpose: "vpc",
      action: "granted",
      method: "local_test",
      noticeVersion: "notice-1",
      parentUserId: ids.parentN,
      childProfileId: null,
    });
    expect(rows[0]?.recordedAt.getTime()).toBeGreaterThanOrEqual(before - 1000);

    const [audit] = await auditRows(ids.famNoConsent, "consent.granted");
    expect(audit).toMatchObject({ actorType: "parent", actorId: ids.parentN, resourceType: "consent_record", resourceId: rows[0]?.id });
    expect(audit?.metadata).toEqual({ purpose: "vpc", method: "local_test", noticeVersion: "notice-1" });
  });

  it("after consent, the same child-data writes go through", async () => {
    const created = await createChildProfile(as(withPin(actors.parentN)), ids.famNoConsent, {
      nickname: "Kid N",
      ageBand: "5-8",
      avatar: "avatar-fox",
      pin: "2468",
      aiLevel: "off",
    });
    expect(created.familyId).toBe(ids.famNoConsent);
  });

  it("writes nothing new when the family already consented under the same notice", async () => {
    const check = verifier(true);
    await recordParentalConsent(as(withPin(actors.parentN)), ids.famNoConsent, { verifier: check, submission: {}, noticeVersion: "notice-1" });
    expect(check.verify).not.toHaveBeenCalled();
    expect(await consentRows(ids.famNoConsent)).toHaveLength(1);
  });

  it("the database refuses a VPC grant without a method", async () => {
    const error = await rejection(() =>
      db.insert(consentRecord).values({ familyId: ids.famNoConsent, purpose: "vpc", action: "granted", noticeVersion: "notice-1" }),
    );
    expect(error).toBeInstanceOf(Error);
  });
});

describe("changing consent needs the grown-up PIN (SS-65)", () => {
  it("denied: without the PIN the parent can't give, withdraw or toggle consent, and nothing is written", async () => {
    const before = (await consentRows(famR)).length;
    const noPin = { ...parentR, grownUpPinVerified: false };
    await expectDenied(
      () => recordParentalConsent(as(actors.parentN), ids.famNoConsent, { verifier: verifier(true), submission: {}, noticeVersion: "notice-1" }),
      "grown_up_pin_required",
    );
    await expectDenied(() => revokeParentalConsent(as(noPin), famR), "grown_up_pin_required");
    await expectDenied(() => setSeparateConsent(as(noPin), famR, { purpose: "gallery", granted: true, noticeVersion: "notice-1" }), "grown_up_pin_required");
    await expectDenied(() => setSeparateConsent(as(noPin), famR, { purpose: "narration", granted: false, noticeVersion: "notice-1" }), "grown_up_pin_required");
    expect((await consentRows(famR)).length).toBe(before);
  });

  it("cross-family: a PIN checked in another family opens nothing here", async () => {
    await expectDenied(() => revokeParentalConsent(as(withPin(actors.parentC)), famR), "outside_family");
  });
});

describe("revokeParentalConsent", () => {
  it("denied: a child can't revoke consent", async () => {
    await expectDenied(() => revokeParentalConsent(as(childR), famR), "child_not_allowed");
  });

  it("cross-family: another family's parent can't revoke it", async () => {
    await expectDenied(() => revokeParentalConsent(as(actors.parentC), famR), "outside_family");
    expect((await getConsentStatus(as(parentR), famR)).vpc).not.toBeNull();
  });

  it("allowed: revokes VPC and every separate consent with it, and audits each one", async () => {
    // The child can use the bookshelf while consent stands.
    expect((await listFamilyBooks(as(childR), famR)).map((b) => b.id)).toEqual([bookR]);

    const status = await revokeParentalConsent(as(parentR), famR);
    // The withdrawal schedules the deletion of the family's child data in 30 days (SS-66).
    expect(status).toEqual({ vpc: null, granted: [], pendingDeletion: expect.any(Date) });

    const revoked = (await consentRows(famR)).filter((r) => r.action === "revoked");
    expect(revoked.map((r) => r.purpose).sort()).toEqual(["co_authors", "narration", "vpc"]);
    expect(revoked.every((r) => r.method === null && r.parentUserId === "parent-r")).toBe(true);
    const audits = await auditRows(famR, "consent.revoked");
    expect(audits.map((a) => a.metadata?.purpose).sort()).toEqual(["co_authors", "narration", "vpc"]);
    expect(audits.every((a) => a.actorId === "parent-r" && a.resourceType === "consent_record")).toBe(true);
  });

  it("halts child-data processing: children are locked out and no new child data is written", async () => {
    await expectDenied(() => listFamilyBooks(as(childR), famR), "consent_required");
    await expectDenied(() => listMyChildBooks(as(childR)), "consent_required");
    await expectDenied(() => getBook(as(childR), bookR), "consent_required");
    await expectDenied(() => createBook(as(parentR), famR, { title: "Synthetic", mode: "kid" }), "consent_required");
    await expectDenied(
      () => createChildProfile(as(parentR), famR, { nickname: "Kid R2", ageBand: "5-8", avatar: "avatar-cat", pin: "2468", aiLevel: "off" }),
      "consent_required",
    );
  });

  it("the parent can still review the family's data after revoking", async () => {
    expect((await listChildProfiles(as(parentR), famR)).map((c) => c.id)).toEqual(["child-r"]);
    expect((await getBook(as(parentR), bookR)).id).toBe(bookR);
  });

  it("revoking again writes nothing", async () => {
    const before = (await consentRows(famR)).length;
    await revokeParentalConsent(as(parentR), famR);
    expect((await consentRows(famR)).length).toBe(before);
  });

  it("granting VPC again leaves the separate consents off until the parent turns them back on", async () => {
    const status = await recordParentalConsent(as(parentR), famR, { verifier: verifier(true), submission: {}, noticeVersion: "notice-1" });
    expect(status.granted).toEqual(["vpc"]);
    expect((await listFamilyBooks(as(childR), famR)).map((b) => b.id)).toEqual([bookR]);
  });
});

describe("setSeparateConsent", () => {
  const on = (purpose: "co_authors" | "narration" | "analytics" | "gallery") => ({ purpose, granted: true, noticeVersion: "notice-1" }) as const;
  const off = (purpose: "co_authors" | "narration" | "analytics" | "gallery") => ({ purpose, granted: false, noticeVersion: "notice-1" }) as const;

  it("every toggle starts off: VPC alone grants no separate consent, and the co-author is refused", async () => {
    expect((await getConsentStatus(as(parentS), famS)).granted).toEqual(["vpc"]);
    await expectDenied(() => getBook(as(actors.parentC), bookS), "consent_required");
  });

  it("denied: a child can't change a toggle", async () => {
    await expectDenied(() => setSeparateConsent(as(childS), famS, on("narration")), "child_not_allowed");
    await expectDenied(() => setSeparateConsent(as(childS), famS, off("narration")), "child_not_allowed");
  });

  it("cross-family: another family's parent (even the invited co-author) can't change a toggle", async () => {
    await expectDenied(() => setSeparateConsent(as(actors.parentC), famS, on("co_authors")), "outside_family");
    await expectDenied(() => setSeparateConsent(as(actors.parentC), famS, off("co_authors")), "outside_family");
    expect((await getConsentStatus(as(parentS), famS)).granted).toEqual(["vpc"]);
  });

  it("denied: no toggle can be turned on before VPC, and nothing is written", async () => {
    await expectDenied(() => setSeparateConsent(as(parentT), famT, on("analytics")), "consent_required");
    expect(await consentRows(famT)).toEqual([]);
    expect(await auditRows(famT, "consent.granted")).toEqual([]);
  });

  it("allowed: turning a toggle off is always open to the parent, and writes nothing when it is already off", async () => {
    expect(await setSeparateConsent(as(parentT), famT, off("analytics"))).toEqual({ vpc: null, granted: [], pendingDeletion: null });
    expect(await consentRows(famT)).toEqual([]);
  });

  it("refuses VPC, unknown purposes and malformed notice versions", async () => {
    for (const purpose of ["vpc", "marketing"]) {
      const error = await rejection(() => setSeparateConsent(as(parentS), famS, { purpose: purpose as never, granted: true, noticeVersion: "notice-1" }));
      expect(error, purpose).toBeInstanceOf(InvalidInputError);
    }
    const error = await rejection(() => setSeparateConsent(as(parentS), famS, { purpose: "narration", granted: true, noticeVersion: "Not A Version!" }));
    expect(error).toBeInstanceOf(InvalidInputError);
    expect((await consentRows(famS)).map((r) => r.purpose)).toEqual(["vpc"]);
  });

  it("allowed: turning a toggle on records a consent row and an audit row, and enables only that feature", async () => {
    const status = await setSeparateConsent(as(parentS), famS, on("co_authors"));
    expect([...status.granted].sort()).toEqual(["co_authors", "vpc"]);

    const rows = (await consentRows(famS)).filter((r) => r.purpose === "co_authors");
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ action: "granted", method: null, noticeVersion: "notice-1", parentUserId: "parent-s", childProfileId: null });
    expect(rows[0]?.recordedAt).toBeInstanceOf(Date);
    expect(Math.abs((rows[0]?.recordedAt.getTime() ?? 0) - Date.now())).toBeLessThan(60_000);
    const [audit] = await auditRows(famS, "consent.granted");
    expect(audit).toMatchObject({ actorType: "parent", actorId: "parent-s", resourceType: "consent_record", resourceId: rows[0]?.id });
    expect(audit?.metadata).toEqual({ purpose: "co_authors", method: null, noticeVersion: "notice-1" });

    // The feature behind the toggle now works on the server.
    expect((await getBook(as(actors.parentC), bookS)).id).toBe(bookS);
  });

  it("toggles are never bundled: turning one on leaves the others off", async () => {
    const status = await setSeparateConsent(as(parentS), famS, on("narration"));
    expect([...status.granted].sort()).toEqual(["co_authors", "narration", "vpc"]);
  });

  it("writes nothing when the toggle is already on", async () => {
    const before = (await consentRows(famS)).length;
    await setSeparateConsent(as(parentS), famS, on("co_authors"));
    expect((await consentRows(famS)).length).toBe(before);
  });

  it("allowed: turning a toggle off records a revocation and its audit row, and disables the feature at once", async () => {
    const status = await setSeparateConsent(as(parentS), famS, off("co_authors"));
    expect([...status.granted].sort()).toEqual(["narration", "vpc"]);

    const revoked = (await consentRows(famS)).filter((r) => r.action === "revoked");
    expect(revoked).toHaveLength(1);
    expect(revoked[0]).toMatchObject({ purpose: "co_authors", method: null, parentUserId: "parent-s" });
    const [audit] = await auditRows(famS, "consent.revoked");
    expect(audit?.metadata).toEqual({ purpose: "co_authors", method: null, noticeVersion: "notice-1" });

    await expectDenied(() => getBook(as(actors.parentC), bookS), "consent_required");
  });

  it("shows every toggle change in the parent's consent history", async () => {
    const history = await listConsentHistory(as(parentS), famS);
    expect(history.map((h) => `${h.purpose}:${h.action}`).sort()).toEqual(
      ["co_authors:granted", "co_authors:revoked", "narration:granted", "vpc:granted"].sort(),
    );
  });
});

describe("toggle changes racing a VPC withdrawal (SS-62)", () => {
  it("a grant whose write runs after a withdrawal writes nothing, and stays off when VPC is given again", async () => {
    const ctx = { db: racing(() => revokeParentalConsent(as(parentU), famU)), actor: parentU };
    await expectDenied(() => setSeparateConsent(ctx, famU, { purpose: "narration", granted: true, noticeVersion: "notice-1" }), "consent_required");
    expect((await consentRows(famU)).filter((r) => r.purpose === "narration")).toEqual([]);
    expect((await auditRows(famU, "consent.granted")).filter((a) => a.metadata?.purpose === "narration")).toEqual([]);

    const status = await recordParentalConsent(as(parentU), famU, { verifier: verifier(true), submission: {}, noticeVersion: "notice-1" });
    expect(status.granted).toEqual(["vpc"]);
  });

  it("a withdrawal whose write runs after a grant revokes that grant too", async () => {
    const ctx = { db: racing(() => setSeparateConsent(as(parentV), famV, { purpose: "gallery", granted: true, noticeVersion: "notice-1" })), actor: parentV };
    expect(await revokeParentalConsent(ctx, famV)).toEqual({ vpc: null, granted: [], pendingDeletion: expect.any(Date) });

    const gallery = (await consentRows(famV)).filter((r) => r.purpose === "gallery").map((r) => r.action);
    expect(gallery).toEqual(["granted", "revoked"]);
    const revokedAudit = (await auditRows(famV, "consent.revoked")).find((a) => a.metadata?.purpose === "gallery");
    expect(revokedAudit?.metadata).toEqual({ purpose: "gallery", method: null, noticeVersion: "notice-1" });

    const status = await recordParentalConsent(as(parentV), famV, { verifier: verifier(true), submission: {}, noticeVersion: "notice-1" });
    expect(status.granted).toEqual(["vpc"]);
  });
});
