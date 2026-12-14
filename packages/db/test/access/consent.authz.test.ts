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
  recordParentalConsent,
  revokeParentalConsent,
  type AccessContext,
  type Database,
  type VpcVerifier,
} from "../../src/access";
import { auditLog, book, childProfile, consentRecord, family, parentUser } from "../../src/schema";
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
const parentR = parent("parent-r", famR);
const childR = child("child-r", famR, "parent-r");
const bookR = "book-r";

beforeAll(async () => {
  ({ db, dispose } = await localD1());
  await seed(db);
  await db.insert(family).values({ id: famR });
  await db.insert(parentUser).values({ id: "parent-r", familyId: famR, name: "Parent R", email: "parent-r@example.test" });
  await grant(db, famR, ["vpc", "co_authors", "narration"], "parent-r");
  await db.insert(childProfile).values({ id: "child-r", familyId: famR, nickname: "Kid R", ageBand: "9-12", avatar: "avatar-owl", pinHash: "hash:synthetic" });
  await db.insert(book).values({ id: bookR, familyId: famR, title: "Synthetic Book R", mode: "kid" });
}, 60_000);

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
    expect(await getConsentStatus(as(actors.parentN), ids.famNoConsent)).toEqual({ vpc: null, granted: [] });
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
    const input = { nickname: "Kid N", ageBand: "5-8", avatar: "avatar-fox", pinHash: "hash:synthetic" } as const;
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
      recordParentalConsent(as(actors.parentN), ids.famNoConsent, { verifier: verifier(true), submission: {}, noticeVersion: "Not A Version!" }),
    );
    expect(error).toBeInstanceOf(InvalidInputError);
    expect(await consentRows(ids.famNoConsent)).toEqual([]);
  });

  it("records nothing when the verifier doesn't confirm the parent", async () => {
    const error = await rejection(() =>
      recordParentalConsent(as(actors.parentN), ids.famNoConsent, { verifier: verifier(false), submission: {}, noticeVersion: "notice-1" }),
    );
    expect(error).toBeInstanceOf(ConsentVerificationError);
    expect(await consentRows(ids.famNoConsent)).toEqual([]);
    expect(await auditRows(ids.famNoConsent, "consent.granted")).toEqual([]);
  });

  it("allowed: records VPC with the verifier's method, the notice version and the time, and audits it", async () => {
    const check = verifier(true);
    const before = Date.now();
    const status = await recordParentalConsent(as(actors.parentN), ids.famNoConsent, {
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
    const created = await createChildProfile(as(actors.parentN), ids.famNoConsent, {
      nickname: "Kid N",
      ageBand: "5-8",
      avatar: "avatar-fox",
      pinHash: "hash:synthetic",
    });
    expect(created.familyId).toBe(ids.famNoConsent);
  });

  it("writes nothing new when the family already consented under the same notice", async () => {
    const check = verifier(true);
    await recordParentalConsent(as(actors.parentN), ids.famNoConsent, { verifier: check, submission: {}, noticeVersion: "notice-1" });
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
    expect(status).toEqual({ vpc: null, granted: [] });

    const revoked = (await consentRows(famR)).filter((r) => r.action === "revoked");
    expect(revoked.map((r) => r.purpose).sort()).toEqual(["co_authors", "narration", "vpc"]);
    expect(revoked.every((r) => r.method === null && r.parentUserId === "parent-r")).toBe(true);
    const audits = await auditRows(famR, "consent.revoked");
    expect(audits.map((a) => a.metadata?.purpose).sort()).toEqual(["co_authors", "narration", "vpc"]);
    expect(audits.every((a) => a.actorId === "parent-r" && a.resourceType === "consent_record")).toBe(true);
  });

  it("halts child-data processing: children are locked out and no new child data is written", async () => {
    await expectDenied(() => listFamilyBooks(as(childR), famR), "consent_required");
    await expectDenied(() => getBook(as(childR), bookR), "consent_required");
    await expectDenied(() => createBook(as(parentR), famR, { title: "Synthetic", mode: "kid" }), "consent_required");
    await expectDenied(
      () => createChildProfile(as(parentR), famR, { nickname: "Kid R2", ageBand: "5-8", avatar: "avatar-cat", pinHash: "hash:synthetic" }),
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
