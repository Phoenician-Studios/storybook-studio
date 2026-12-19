import type { AdminActor, SystemActor } from "@storybook-studio/policy";
import { daysToMs, retentionPeriods } from "@storybook-studio/policy";
import { and, eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  AccessDeniedError,
  createChildProfile,
  createParentAuth,
  deleteFamilyAccount,
  expireLegalHolds,
  getParentActor,
  InvalidInputError,
  maxGrownUpAttempts,
  purgeClosedAccounts,
  purgeDeletedMedia,
  resumeAccountDeletions,
  setGrownUpPin,
  setLegalHold,
  startKidMode,
  type Database,
  type MediaBucket,
  type OutgoingEmail,
  type ParentAuth,
  type ParentAuthConfig,
} from "../../src/access";
import {
  accountDeletion,
  address,
  aiUseLog,
  asset,
  auditLog,
  authAccount,
  authSession,
  book,
  childProfile,
  consentRecord,
  contributor,
  emailContact,
  waitlistEntry,
  family,
  grownUpUnlock,
  mediaDeletion,
  order,
  page,
  parentUser,
  withdrawalDeletion,
} from "../../src/schema";
import { recordEmailContact } from "../../src/access/emailContacts";
import { localD1 } from "./d1";
import { grant, parent } from "./seed";

// Deleting the whole family account (SS-165) on a local D1 and R2 through
// Better Auth's real session cookies: behind the grown-up PIN and the account
// password, everything of the family goes (children through the SS-66
// statements, R2 objects included), sessions end, and only what the
// retention schedule keeps stays (consent records, the audit log, orders).
// A legal hold records the request and blocks it until the hold ends (with
// SS-167's expiry rule). Allowed, denied and cross-family cases. The nightly
// rules that finish pending requests and delete what closed accounts kept.
// Synthetic data only.

const origin = "http://localhost:3000";
const outbox: OutgoingEmail[] = [];
const password = "correct horse battery";
const grownUpPin = "3917";
const day = 86_400_000;

let db: Database;
let bucket: MediaBucket;
let dispose: () => Promise<void>;
let auth: ParentAuth;

const config: ParentAuthConfig = {
  appEnv: "local",
  baseURL: origin,
  secret: "synthetic-test-secret-at-least-32-characters-long",
  turnstileSecretKey: "synthetic-turnstile-secret",
  turnstileAllowedHostnames: [],
  email: {
    send: async (message) => {
      outbox.push(message);
    },
  },
};

const staff: AdminActor = { kind: "admin", staffId: "staff-synthetic-1" };
const retentionJob: SystemActor = { kind: "system", job: "retention" };
const backupJob: SystemActor = { kind: "system", job: "backup" };
const realFetch = globalThis.fetch;

beforeEach(async () => {
  ({ db, bucket, dispose } = await localD1());
  auth = createParentAuth(db, config);
  vi.stubGlobal("fetch", async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (url.startsWith("https://challenges.cloudflare.com/turnstile/v0/siteverify")) {
      return Response.json({ success: true, hostname: "app.example.test", "error-codes": [] });
    }
    return realFetch(input, init);
  });
});

afterEach(async () => {
  vi.unstubAllGlobals();
  await dispose();
});

let ip = 0;
function post(path: string, body: unknown, cookie?: string): Request {
  const headers = new Headers({ "content-type": "application/json", origin, "x-captcha-response": "turnstile-pass" });
  headers.set("x-forwarded-for", `198.51.100.${(ip++ % 250) + 1}`);
  if (cookie) headers.set("cookie", cookie);
  return new Request(`${origin}/api/auth${path}`, { method: "POST", headers, body: JSON.stringify(body) });
}

const cookieOf = (response: Response) =>
  response.headers
    .getSetCookie()
    .map((c) => c.split(";")[0])
    .join("; ");
const h = (cookie: string) => new Headers({ cookie });

async function signIn(email: string): Promise<Response> {
  return auth.handler(post("/sign-in/email", { email, password }));
}

let keyN = 0;
const nextKey = () => `media/00000000-0000-4000-c000-${String(++keyN).padStart(12, "0")}`;
const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47]).buffer;

/**
 * A verified parent with VPC, the grown-up PIN set (the gate open on this
 * session), two children, a book of each child's, a shared book with the
 * parent's own page, files in R2 on each, an address and an order.
 */
async function makeFamily(tag: string) {
  const email = `parent-${tag}@example.test`;
  expect((await auth.handler(post("/sign-up/email", { name: "Synthetic Parent", email, password }))).status).toBe(200);
  const link = [...outbox].reverse().find((m) => m.to === email)?.text.match(/https?:\/\/\S+/)?.[0];
  if (!link) throw new Error("No verification link");
  expect((await auth.handler(new Request(link, { headers: { origin } }))).status).toBe(302);
  const cookie = cookieOf(await signIn(email));
  const [row] = await db.select().from(parentUser).where(eq(parentUser.email, email));
  if (!row) throw new Error("No parent row");
  const familyId = row.familyId;
  const parentUserId = row.id;
  await grant(db, familyId, ["vpc", "narration"], parentUserId);
  expect(await setGrownUpPin(auth, db, h(cookie), { password, pin: grownUpPin })).toBe("saved");
  const pinActor = parent(parentUserId, familyId, true);
  const kids: string[] = [];
  for (const [n, pin] of [["One", "2468"], ["Two", "1357"]] as const) {
    const kid = await createChildProfile({ db, actor: pinActor }, familyId, { nickname: `Kid ${tag} ${n}`, ageBand: "5-8", avatar: "avatar-fox", pin, aiLevel: "off" });
    kids.push(kid.id);
  }
  const keys: string[] = [];
  const file = async (bookId: string, by: { child?: string; parent?: string }) => {
    const id = crypto.randomUUID();
    const r2Key = nextKey();
    keys.push(r2Key);
    await bucket.put(r2Key, png, { httpMetadata: { contentType: "image/png" }, onlyIf: { etagDoesNotMatch: "*" } });
    await db.insert(asset).values({
      id,
      familyId,
      bookId,
      kind: "drawing",
      status: "ready",
      r2Key,
      contentType: "image/png",
      byteSize: 4,
      createdByChildProfileId: by.child ?? null,
      createdByParentUserId: by.parent ?? null,
    });
    return id;
  };
  const books = [`book-${tag}-1`, `book-${tag}-2`, `book-${tag}-shared`];
  await db.insert(book).values(books.map((id) => ({ id, familyId, title: "Synthetic book", mode: "co" as const })));
  const [k1, k2] = kids as [string, string];
  await db.insert(contributor).values([
    { id: `c-${tag}-1`, bookId: books[0]!, childProfileId: k1, role: "writer" },
    { id: `c-${tag}-2`, bookId: books[1]!, childProfileId: k2, role: "writer" },
    { id: `c-${tag}-s1`, bookId: books[2]!, childProfileId: k1, role: "writer" },
    { id: `c-${tag}-sp`, bookId: books[2]!, parentUserId, role: "writer" },
  ]);
  await db.insert(page).values([
    { id: `p-${tag}-1`, bookId: books[0]!, position: 0, text: "Synthetic", writerContributorId: `c-${tag}-1`, drawingAssetId: await file(books[0]!, { child: k1 }) },
    { id: `p-${tag}-2`, bookId: books[1]!, position: 0, text: "Synthetic", writerContributorId: `c-${tag}-2`, drawingAssetId: await file(books[1]!, { child: k2 }) },
    { id: `p-${tag}-s1`, bookId: books[2]!, position: 0, text: "Synthetic", writerContributorId: `c-${tag}-s1`, drawingAssetId: await file(books[2]!, { child: k1 }) },
    // The parent's own page: not a child's, so only the whole-account deletion takes it.
    { id: `p-${tag}-sp`, bookId: books[2]!, position: 1, text: "Synthetic", writerContributorId: `c-${tag}-sp`, drawingAssetId: await file(books[2]!, { parent: parentUserId }) },
  ]);
  await db.insert(aiUseLog).values({
    familyId,
    bookId: books[2]!,
    pageId: `p-${tag}-sp`,
    actorType: "parent",
    feature: "story_coach",
    provider: "anthropic",
    model: "synthetic-model",
    occurredAt: new Date(),
  });
  const addressId = crypto.randomUUID();
  await db.insert(address).values({
    id: addressId,
    familyId,
    createdByParentUserId: parentUserId,
    recipientName: "Synthetic Recipient",
    line1: "1 Example Street",
    city: "Exampleton",
    region: "EX",
    postalCode: "00000",
  });
  const orderId = crypto.randomUUID();
  await db.insert(order).values({ id: orderId, familyId, placedByParentUserId: parentUserId, shippingAddressId: addressId, status: "paid", subtotalCents: 2000, taxCents: 160, totalCents: 2160 });
  return { email, cookie, familyId, parentUserId, kids, books, keys, orderId };
}

type Family = Awaited<ReturnType<typeof makeFamily>>;

const media = () => ({ bucket });

async function count(table: typeof childProfile | typeof book | typeof asset | typeof parentUser, familyId: string) {
  return (await db.select().from(table).where(eq(table.familyId, familyId))).length;
}

async function r2Has(key: string): Promise<boolean> {
  return (await bucket.get(key)) !== null;
}

/** Nothing of the family's is gone: children, books, files and R2 objects, parent and sign-in. */
async function expectIntact(fam: Family) {
  expect(await count(childProfile, fam.familyId)).toBe(2);
  expect(await count(book, fam.familyId)).toBe(3);
  expect(await count(asset, fam.familyId)).toBe(fam.keys.length);
  expect(await count(parentUser, fam.familyId)).toBe(1);
  for (const key of fam.keys) expect(await r2Has(key)).toBe(true);
  expect(await getParentActor(auth, db, h(fam.cookie))).not.toBeNull();
}

async function holdFamily(familyId: string, expiresAt: number) {
  await setLegalHold({ db, actor: staff }, { familyId, reasonCode: "litigation", expiresAt: new Date(expiresAt) });
}

describe("deleteFamilyAccount", () => {
  it("allowed: with the grown-up PIN and the password, deletes the family's data, R2 objects included, and keeps only what the schedule keeps", async () => {
    const fam = await makeFamily("ok");
    const other = await makeFamily("other");
    const result = await deleteFamilyAccount(auth, db, media(), h(fam.cookie), { password });
    expect(result).toEqual({ status: "deleted", children: 2, books: 3, files: 4, filesPending: 0 });

    // Children (the SS-66 path), books, files, R2 objects: all gone.
    expect(await count(childProfile, fam.familyId)).toBe(0);
    expect(await count(book, fam.familyId)).toBe(0);
    expect(await count(asset, fam.familyId)).toBe(0);
    expect(await db.select().from(page).where(eq(page.bookId, fam.books[2]!))).toEqual([]);
    expect(await db.select().from(aiUseLog).where(eq(aiUseLog.familyId, fam.familyId))).toEqual([]);
    for (const key of fam.keys) expect(await r2Has(key)).toBe(false);
    expect(await db.select().from(mediaDeletion).where(eq(mediaDeletion.familyId, fam.familyId))).toEqual([]);
    // The parent account, its sessions, credentials and unlocks, and the address.
    expect(await count(parentUser, fam.familyId)).toBe(0);
    expect(await db.select().from(authSession).where(eq(authSession.parentUserId, fam.parentUserId))).toEqual([]);
    expect(await db.select().from(authAccount).where(eq(authAccount.parentUserId, fam.parentUserId))).toEqual([]);
    expect(await db.select().from(grownUpUnlock).where(eq(grownUpUnlock.familyId, fam.familyId))).toEqual([]);
    expect(await db.select().from(address).where(eq(address.familyId, fam.familyId))).toEqual([]);
    // Signed out, and the account can't sign in again.
    expect(await getParentActor(auth, db, h(fam.cookie))).toBeNull();
    expect((await signIn(fam.email)).status).not.toBe(200);

    // Kept (accountDeletionKeeps): consent records without the parent, the order without the parent or address, the audit log.
    const consents = await db.select().from(consentRecord).where(eq(consentRecord.familyId, fam.familyId));
    expect(consents.length).toBeGreaterThan(0);
    expect(consents.every((c) => c.parentUserId === null)).toBe(true);
    const [kept] = await db.select().from(order).where(eq(order.id, fam.orderId));
    expect(kept).toMatchObject({ familyId: fam.familyId, placedByParentUserId: null, shippingAddressId: null, taxCents: 160 });
    const [request] = await db.select().from(accountDeletion).where(eq(accountDeletion.familyId, fam.familyId));
    expect(request).toMatchObject({ status: "completed" });
    expect(await db.select().from(family).where(eq(family.id, fam.familyId))).toHaveLength(1);

    // The audit rows: IDs and counts only, never a name or an email.
    const audits = await db.select().from(auditLog).where(eq(auditLog.familyId, fam.familyId));
    const deleted = audits.filter((a) => a.action === "account.deleted");
    expect(deleted).toHaveLength(1);
    expect(deleted[0]).toMatchObject({ actorType: "parent", actorId: fam.parentUserId, resourceType: "account_deletion", resourceId: request?.id });
    expect(deleted[0]?.metadata).toEqual({ children: 2, books: 3, files: 4, parents: 1 });
    expect(audits.filter((a) => a.action === "account.deletion_requested")).toHaveLength(1);
    const perChild = audits.filter((a) => a.action === "child_profile.deleted");
    expect(perChild.map((a) => a.resourceId).sort()).toEqual([...fam.kids].sort());
    expect(perChild.every((a) => a.metadata?.reason === "account_deleted")).toBe(true);
    const text = JSON.stringify(audits);
    expect(text).not.toContain(fam.email);
    expect(text).not.toContain("Synthetic Parent");
    expect(text).not.toContain(password);
    expect(text).not.toContain("Kid ok");

    // Cross-family: the other family is untouched.
    await expectIntact(other);
  });

  it("allowed: the print files of the family's books (SS-97) go with the account, R2 objects included", async () => {
    const fam = await makeFamily("print");
    const r2Key = nextKey();
    await bucket.put(r2Key, png, { httpMetadata: { contentType: "application/pdf" }, onlyIf: { etagDoesNotMatch: "*" } });
    await db.insert(asset).values({ id: crypto.randomUUID(), familyId: fam.familyId, bookId: fam.books[2]!, kind: "print_pdf", status: "ready", r2Key, contentType: "application/pdf" });
    expect((await deleteFamilyAccount(auth, db, media(), h(fam.cookie), { password })).status).toBe("deleted");
    expect(await db.select().from(asset).where(eq(asset.r2Key, r2Key))).toEqual([]);
    expect(await r2Has(r2Key)).toBe(false);
  });

  it("allowed without VPC: a parent who withdrew consent can still delete, and a scheduled withdrawal deletion goes with the account", async () => {
    const fam = await makeFamily("novpc");
    await db.insert(consentRecord).values({ familyId: fam.familyId, parentUserId: fam.parentUserId, purpose: "vpc", action: "revoked", noticeVersion: "test-1" });
    await db.insert(withdrawalDeletion).values({ familyId: fam.familyId, status: "scheduled", withdrawnAt: new Date(), deleteAfter: new Date(Date.now() + 30 * day) });
    expect((await deleteFamilyAccount(auth, db, media(), h(fam.cookie), { password })).status).toBe("deleted");
    expect(await count(childProfile, fam.familyId)).toBe(0);
    expect(await db.select().from(withdrawalDeletion).where(eq(withdrawalDeletion.familyId, fam.familyId))).toEqual([]);
  });

  it("denied: without the grown-up PIN unlocked on this session, nothing is deleted or recorded", async () => {
    const fam = await makeFamily("nopin");
    const other = cookieOf(await signIn(fam.email));
    await expect(deleteFamilyAccount(auth, db, media(), h(other), { password })).rejects.toMatchObject({ name: "AccessDeniedError", reason: "grown_up_pin_required" });
    await expectIntact(fam);
    expect(await db.select().from(accountDeletion).where(eq(accountDeletion.familyId, fam.familyId))).toEqual([]);
  });

  it("denied: a wrong password deletes nothing, and repeated tries lock it out", async () => {
    const fam = await makeFamily("pw");
    for (let i = 0; i < maxGrownUpAttempts; i++) {
      expect(await deleteFamilyAccount(auth, db, media(), h(fam.cookie), { password: "wrong password here" })).toEqual({ status: "wrong_password" });
    }
    expect(await deleteFamilyAccount(auth, db, media(), h(fam.cookie), { password })).toEqual({ status: "rate_limited" });
    await expectIntact(fam);
    expect(await db.select().from(accountDeletion).where(eq(accountDeletion.familyId, fam.familyId))).toEqual([]);
    const lockout = await db.select().from(auditLog).where(and(eq(auditLog.familyId, fam.familyId), eq(auditLog.action, "grown_up_pin.locked_out")));
    expect(lockout).toHaveLength(1);
  });

  it("denied: no session, a device in kid mode, or a bad password field", async () => {
    const fam = await makeFamily("kid");
    await expect(deleteFamilyAccount(auth, db, media(), new Headers(), { password })).rejects.toMatchObject({ reason: "not_found" });
    await expect(deleteFamilyAccount(auth, db, media(), h(fam.cookie), { password: "" })).rejects.toBeInstanceOf(InvalidInputError);
    expect(await startKidMode(auth, db, h(fam.cookie))).toBe(true);
    await expect(deleteFamilyAccount(auth, db, media(), h(fam.cookie), { password })).rejects.toBeInstanceOf(AccessDeniedError);
    expect(await count(childProfile, fam.familyId)).toBe(2);
    expect(await count(parentUser, fam.familyId)).toBe(1);
  });

  it("cross-family: a parent's session only ever deletes their own family; their co-author row on another family's book goes, that family's page stays", async () => {
    const a = await makeFamily("xa");
    const b = await makeFamily("xb");
    // Parent B co-wrote a page in family A's shared book.
    await db.insert(contributor).values({ id: "c-xb-on-a", bookId: a.books[2]!, parentUserId: b.parentUserId, role: "writer", invitedByParentUserId: a.parentUserId });
    await db.insert(page).values({ id: "p-xb-on-a", bookId: a.books[2]!, position: 2, text: "Synthetic", writerContributorId: "c-xb-on-a" });
    expect((await deleteFamilyAccount(auth, db, media(), h(b.cookie), { password })).status).toBe("deleted");
    await expectIntact(a);
    const [kept] = await db.select().from(page).where(eq(page.id, "p-xb-on-a"));
    expect(kept).toMatchObject({ bookId: a.books[2], writerContributorId: null });
    expect(await count(childProfile, b.familyId)).toBe(0);
  });

  it("keeps the rows and the request when R2 fails: the queue holds every key and the nightly purge finishes", async () => {
    const fam = await makeFamily("storage");
    const broken: MediaBucket = { get: (k) => bucket.get(k), put: (k, v, o) => bucket.put(k, v, o), delete: async () => Promise.reject(new Error("R2 unavailable")) };
    const result = await deleteFamilyAccount(auth, db, { bucket: broken }, h(fam.cookie), { password });
    expect(result).toMatchObject({ status: "deleted", files: 4, filesPending: 4 });
    expect(await count(asset, fam.familyId)).toBe(0);
    const queued = await db.select().from(mediaDeletion).where(eq(mediaDeletion.familyId, fam.familyId));
    expect(queued.map((q) => q.r2Key).sort()).toEqual([...fam.keys].sort());
    expect(await purgeDeletedMedia({ db, actor: retentionJob }, bucket)).toBe(4);
    for (const key of fam.keys) expect(await r2Has(key)).toBe(false);
  });

  it("allowed: the parents' Plunk contacts are marked for deletion in the same batch (SS-180); another family's are not", async () => {
    const fam = await makeFamily("plunk");
    const other = await makeFamily("plunk-other");
    // As a Plunk send would have recorded them (the test sender is the local outbox, so nothing is tracked by itself).
    await recordEmailContact(db, fam.email, "plunk");
    await recordEmailContact(db, other.email, "plunk");
    expect((await deleteFamilyAccount(auth, db, media(), h(fam.cookie), { password })).status).toBe("deleted");
    const [mine] = await db.select().from(emailContact).where(eq(emailContact.email, fam.email));
    expect(mine?.deleteRequestedAt).toBeInstanceOf(Date);
    const [theirs] = await db.select().from(emailContact).where(eq(emailContact.email, other.email));
    expect(theirs?.deleteRequestedAt).toBeNull();
  });

  it("allowed: the parents leave the waitlist in the same batch (SS-45); another family's entry stays, and a hold keeps it", async () => {
    const fam = await makeFamily("waitlist");
    const other = await makeFamily("waitlist-other");
    const held = await makeFamily("waitlist-held");
    const at = new Date();
    await db.insert(waitlistEntry).values([fam, other, held].map((f) => ({ email: f.email.toLowerCase(), adultAttestedAt: at, createdAt: at, confirmedAt: at, emailWindowStartedAt: at })));
    await holdFamily(held.familyId, Date.now() + 2 * day);
    expect((await deleteFamilyAccount(auth, db, media(), h(fam.cookie), { password })).status).toBe("deleted");
    expect(await deleteFamilyAccount(auth, db, media(), h(held.cookie), { password })).toEqual({ status: "held" });
    const left = (await db.select({ email: waitlistEntry.email }).from(waitlistEntry)).map((r) => r.email).sort();
    expect(left).toEqual([other.email.toLowerCase(), held.email.toLowerCase()].sort());
  });

  it("legal hold: the Plunk contacts stay unmarked while the deletion is held, and are marked when it runs (SS-180)", async () => {
    const fam = await makeFamily("plunk-held");
    await recordEmailContact(db, fam.email, "plunk");
    const now = Date.now();
    await holdFamily(fam.familyId, now + 2 * day);
    expect(await deleteFamilyAccount(auth, db, media(), h(fam.cookie), { password })).toEqual({ status: "held" });
    expect((await db.select().from(emailContact).where(eq(emailContact.email, fam.email)))[0]?.deleteRequestedAt).toBeNull();
    expect((await expireLegalHolds({ db, actor: retentionJob }, now + 3 * day)).released).toBe(1);
    expect((await resumeAccountDeletions({ db, actor: retentionJob }, media())).deleted).toBe(1);
    expect((await db.select().from(emailContact).where(eq(emailContact.email, fam.email)))[0]?.deleteRequestedAt).toBeInstanceOf(Date);
  });

  it("legal hold: the parent gets `held`, nothing is deleted, the request is recorded and runs once the hold expires (SS-167 expiry rule)", async () => {
    const fam = await makeFamily("held");
    const now = Date.now();
    await holdFamily(fam.familyId, now + 2 * day);
    expect(await deleteFamilyAccount(auth, db, media(), h(fam.cookie), { password })).toEqual({ status: "held" });
    await expectIntact(fam);
    const [request] = await db.select().from(accountDeletion).where(eq(accountDeletion.familyId, fam.familyId));
    expect(request).toMatchObject({ status: "pending" });
    // Asking again doesn't record a second request.
    expect(await deleteFamilyAccount(auth, db, media(), h(fam.cookie), { password })).toEqual({ status: "held" });
    expect(await db.select().from(accountDeletion).where(eq(accountDeletion.familyId, fam.familyId))).toHaveLength(1);

    // The nightly rule leaves it while the hold lasts.
    expect(await resumeAccountDeletions({ db, actor: retentionJob }, media())).toEqual({ deleted: 0, held: 1, filesPending: 0 });
    await expectIntact(fam);

    // The hold expires (the sweep's first rule); the request runs the same night.
    expect((await expireLegalHolds({ db, actor: retentionJob }, now + 3 * day)).released).toBe(1);
    expect(await resumeAccountDeletions({ db, actor: retentionJob }, media())).toEqual({ deleted: 1, held: 0, filesPending: 0 });
    expect(await count(childProfile, fam.familyId)).toBe(0);
    expect(await count(parentUser, fam.familyId)).toBe(0);
    for (const key of fam.keys) expect(await r2Has(key)).toBe(false);
    const [done] = await db.select().from(accountDeletion).where(eq(accountDeletion.familyId, fam.familyId));
    expect(done).toMatchObject({ id: request?.id, status: "completed" });
    const [audit] = await db.select().from(auditLog).where(and(eq(auditLog.familyId, fam.familyId), eq(auditLog.action, "account.deleted")));
    expect(audit).toMatchObject({ actorType: "system", actorId: "job:retention" });
    // Idempotent: nothing more to do.
    expect(await resumeAccountDeletions({ db, actor: retentionJob }, media())).toEqual({ deleted: 0, held: 0, filesPending: 0 });
  });
});

describe("resumeAccountDeletions", () => {
  it("allowed: finishes a request a failure left pending, for that family only", async () => {
    const fam = await makeFamily("resume");
    const other = await makeFamily("resume-other");
    // As if the request was recorded and the batch then failed.
    await db.insert(accountDeletion).values({ familyId: fam.familyId, status: "pending", requestedAt: new Date() });
    expect(await resumeAccountDeletions({ db, actor: retentionJob }, media())).toEqual({ deleted: 1, held: 0, filesPending: 0 });
    expect(await count(childProfile, fam.familyId)).toBe(0);
    expect(await count(parentUser, fam.familyId)).toBe(0);
    await expectIntact(other);
  });

  it("a child created between the snapshot and the batch is deleted too, with its audit row (regression)", async () => {
    const fam = await makeFamily("race");
    await db.insert(accountDeletion).values({ familyId: fam.familyId, status: "pending", requestedAt: new Date() });
    const lateKid = "kid-race-late";
    const batch = db.batch.bind(db);
    const spy = vi.spyOn(db, "batch").mockImplementationOnce(async (statements) => {
      await db.insert(childProfile).values({ id: lateKid, familyId: fam.familyId, nickname: "Kid Late", ageBand: "5-8", avatar: "avatar-fox", pinHash: "hash:synthetic" });
      return batch(statements);
    });
    expect(await resumeAccountDeletions({ db, actor: retentionJob }, media())).toMatchObject({ deleted: 1 });
    spy.mockRestore();
    expect(await count(childProfile, fam.familyId)).toBe(0);
    const audits = await db.select().from(auditLog).where(and(eq(auditLog.familyId, fam.familyId), eq(auditLog.action, "child_profile.deleted")));
    expect(audits.map((a) => a.resourceId).sort()).toEqual([...fam.kids, lateKid].sort());
    expect(audits.every((a) => a.metadata?.reason === "account_deleted")).toBe(true);
    expect(JSON.stringify(audits)).not.toContain("Kid Late");
  });

  it("a child profile being created while the account is deleted writes nothing: consent ends in the same batch (regression)", async () => {
    const fam = await makeFamily("inflight");
    await db.insert(accountDeletion).values({ familyId: fam.familyId, status: "pending", requestedAt: new Date() });
    const batch = db.batch.bind(db);
    // createChildProfile has authorized and hashed the PIN; the account is deleted just before its insert batch runs.
    const spy = vi.spyOn(db, "batch").mockImplementationOnce(async (statements) => {
      expect(await resumeAccountDeletions({ db, actor: retentionJob }, media())).toMatchObject({ deleted: 1 });
      return batch(statements);
    });
    await expect(
      createChildProfile({ db, actor: parent(fam.parentUserId, fam.familyId, true) }, fam.familyId, { nickname: "Kid Inflight", ageBand: "5-8", avatar: "avatar-fox", pin: "8642", aiLevel: "off" }),
    ).rejects.toMatchObject({ reason: "consent_required" });
    spy.mockRestore();
    expect(await count(childProfile, fam.familyId)).toBe(0);
    // Every consent the family had ends with a revocation row, kept with the records.
    const vpc = await db.select().from(consentRecord).where(and(eq(consentRecord.familyId, fam.familyId), eq(consentRecord.purpose, "vpc")));
    expect(vpc.map((c) => c.action)).toEqual(["granted", "revoked"]);
    const narration = await db.select().from(consentRecord).where(and(eq(consentRecord.familyId, fam.familyId), eq(consentRecord.purpose, "narration")));
    expect(narration.map((c) => c.action)).toEqual(["granted", "revoked"]);
    const revokedAudits = await db.select().from(auditLog).where(and(eq(auditLog.familyId, fam.familyId), eq(auditLog.action, "consent.revoked")));
    expect(revokedAudits.map((a) => a.metadata?.purpose).sort()).toEqual(["narration", "vpc"]);
    expect(revokedAudits.every((a) => a.actorType === "system" && a.metadata?.reason === "account_deleted")).toBe(true);
  });

  it("denied: a parent, staff or the backup job can't run it", async () => {
    const fam = await makeFamily("resume-denied");
    await db.insert(accountDeletion).values({ familyId: fam.familyId, status: "pending", requestedAt: new Date() });
    await expect(resumeAccountDeletions({ db, actor: parent(fam.parentUserId, fam.familyId, true) }, media())).rejects.toMatchObject({ reason: "system_only" });
    await expect(resumeAccountDeletions({ db, actor: staff }, media())).rejects.toMatchObject({ reason: "system_only" });
    await expect(resumeAccountDeletions({ db, actor: backupJob }, media())).rejects.toMatchObject({ reason: "system_not_allowed" });
    await expectIntact(fam);
  });
});

describe("purgeClosedAccounts", () => {
  it("allowed: deletes consent records and the audit log 3 years after closing, orders after 7 years, then the family row", async () => {
    const fam = await makeFamily("closed");
    const active = await makeFamily("active");
    expect((await deleteFamilyAccount(auth, db, media(), h(fam.cookie), { password })).status).toBe("deleted");
    const job = { db, actor: retentionJob };
    const now = Date.now();

    // Before 3 years: nothing due.
    expect(await purgeClosedAccounts(job, now + daysToMs(retentionPeriods.closedAccountRecordDays) - day)).toEqual({ records: 0, families: 0, held: 0 });
    expect((await db.select().from(consentRecord).where(eq(consentRecord.familyId, fam.familyId))).length).toBeGreaterThan(0);

    // After 3 years: consent records and audit rows go; the order is kept for tax, so the family row stays.
    const r3 = await purgeClosedAccounts(job, now + daysToMs(retentionPeriods.closedAccountRecordDays) + day);
    expect(r3.records).toBeGreaterThan(0);
    expect(r3.families).toBe(0);
    expect(await db.select().from(consentRecord).where(eq(consentRecord.familyId, fam.familyId))).toEqual([]);
    expect(await db.select().from(auditLog).where(eq(auditLog.familyId, fam.familyId))).toEqual([]);
    expect(await db.select().from(order).where(eq(order.id, fam.orderId))).toHaveLength(1);

    // After 7 years from the order: the order goes, then the empty family row and its request.
    const r7 = await purgeClosedAccounts(job, now + daysToMs(retentionPeriods.orderRecordDays) + day);
    expect(r7).toEqual({ records: 1, families: 1, held: 0 });
    expect(await db.select().from(family).where(eq(family.id, fam.familyId))).toEqual([]);
    expect(await db.select().from(accountDeletion).where(eq(accountDeletion.familyId, fam.familyId))).toEqual([]);

    // Cross-family: an open account's records and orders are never touched, however old.
    await expectIntact(active);
    expect(await db.select().from(order).where(eq(order.id, active.orderId))).toHaveLength(1);
    expect((await db.select().from(consentRecord).where(eq(consentRecord.familyId, active.familyId))).length).toBeGreaterThan(0);
  });

  it("accounts already cleared but still keeping a young order never fill the nightly limit (regression)", async () => {
    const fam = await makeFamily("starved");
    expect((await deleteFamilyAccount(auth, db, media(), h(fam.cookie), { password })).status).toBe("deleted");
    const now = Date.now();
    const closedAt = new Date(now - daysToMs(retentionPeriods.closedAccountRecordDays) - 2 * day);
    // 200 closed accounts (the nightly limit) whose records are gone, each keeping a recent order.
    const stuck = Array.from({ length: 200 }, (_, i) => `fam-stuck-${i}`);
    // Small chunks keep each statement under D1's bound-parameter limit; one batch sends them in a
    // single round trip instead of 120 (the setup alone took most of this test's time, SS-175).
    const inserts = [];
    for (let i = 0; i < stuck.length; i += 5) {
      const chunk = stuck.slice(i, i + 5);
      inserts.push(
        db.insert(family).values(chunk.map((id) => ({ id }))),
        db.insert(accountDeletion).values(chunk.map((familyId) => ({ familyId, status: "completed" as const, requestedAt: closedAt, completedAt: closedAt }))),
        db.insert(order).values(chunk.map((familyId) => ({ familyId, status: "paid" as const }))),
      );
    }
    const [first, ...rest] = inserts;
    if (first) await db.batch([first, ...rest]);
    // The account under test closed 3 years ago too, so its records are due.
    await db.update(accountDeletion).set({ completedAt: closedAt }).where(eq(accountDeletion.familyId, fam.familyId));
    const r = await purgeClosedAccounts({ db, actor: retentionJob }, now);
    expect(r.records).toBeGreaterThan(0);
    expect(await db.select().from(auditLog).where(eq(auditLog.familyId, fam.familyId))).toEqual([]);
    expect(await db.select().from(consentRecord).where(eq(consentRecord.familyId, fam.familyId))).toEqual([]);
    // The stuck accounts keep their orders and family rows, and cost nothing.
    expect(await purgeClosedAccounts({ db, actor: retentionJob }, now)).toEqual({ records: 0, families: 0, held: 0 });
    expect((await db.select().from(order)).length).toBeGreaterThanOrEqual(200);
  });

  it("skips a closed account on legal hold", async () => {
    const fam = await makeFamily("closed-held");
    expect((await deleteFamilyAccount(auth, db, media(), h(fam.cookie), { password })).status).toBe("deleted");
    const now = Date.now();
    await holdFamily(fam.familyId, now + 30 * day);
    const r = await purgeClosedAccounts({ db, actor: retentionJob }, now + daysToMs(retentionPeriods.orderRecordDays) + day);
    expect(r).toEqual({ records: 0, families: 0, held: 1 });
    expect((await db.select().from(consentRecord).where(eq(consentRecord.familyId, fam.familyId))).length).toBeGreaterThan(0);
  });

  it("denied: a parent, staff or the backup job can't run it", async () => {
    const fam = await makeFamily("closed-denied");
    expect((await deleteFamilyAccount(auth, db, media(), h(fam.cookie), { password })).status).toBe("deleted");
    const later = Date.now() + daysToMs(retentionPeriods.orderRecordDays) + day;
    await expect(purgeClosedAccounts({ db, actor: parent("parent-x", fam.familyId, true) }, later)).rejects.toMatchObject({ reason: "system_only" });
    await expect(purgeClosedAccounts({ db, actor: staff }, later)).rejects.toMatchObject({ reason: "system_only" });
    await expect(purgeClosedAccounts({ db, actor: backupJob }, later)).rejects.toMatchObject({ reason: "system_not_allowed" });
    expect(await db.select().from(family).where(eq(family.id, fam.familyId))).toHaveLength(1);
  });
});
