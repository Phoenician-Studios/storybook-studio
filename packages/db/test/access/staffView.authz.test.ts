import { createOTP } from "@better-auth/utils/otp";
import { eq } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import {
  AccessDeniedError,
  completeStaffEnrollment,
  createStaffAccount,
  createStaffAuth,
  disableStaffAccount,
  endStaffView,
  findStaffViewTarget,
  InvalidInputError,
  listPages,
  purgeStaffAuthRecords,
  recordStaffViewPage,
  resolveStaffView,
  startStaffEnrollment,
  startStaffView,
  updatePageText,
  type Database,
} from "../../src/access";
import { auditLog, parentUser, staffAuthSession, staffViewPage, staffViewSession } from "../../src/schema";
import { localD1 } from "./d1";
import { actors, ids, seed } from "./seed";

// The god view (SS-190) on a local D1: only a signed-in staff member starts
// one, with a reason; the view resolves to the parent or child actor with a
// staff-view mark, which reads but never writes; it ends on Exit, when the
// staff session ends, and in the nightly sweep; and its denials are never
// filed where the family can read them. Synthetic data only.

const origin = "http://localhost:3000";
const passToken = "turnstile-pass";
const staffSecret = "synthetic-staff-secret-at-least-32-characters";
const password = "synthetic staff passphrase";
const reason = "Synthetic support ticket 0001";

let db: Database;
let dispose: () => Promise<void>;
const realFetch = globalThis.fetch;
const staff = () =>
  createStaffAuth(db, { appEnv: "local", baseURL: origin, secret: staffSecret, turnstileSecretKey: "synthetic-turnstile-secret", turnstileAllowedHostnames: [] });

beforeAll(async () => {
  ({ db, dispose } = await localD1());
  await seed(db);
  await db.update(parentUser).set({ emailVerified: true });
  await db.update(parentUser).set({ emailVerified: false }).where(eq(parentUser.id, ids.parentC));
});

afterAll(async () => {
  await dispose();
});

beforeEach(() => {
  vi.stubGlobal("fetch", async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (url.startsWith("https://challenges.cloudflare.com/turnstile/v0/siteverify")) {
      return Response.json({ success: true, hostname: "localhost", "error-codes": [] });
    }
    return realFetch(input, init);
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

let ip = 0;
function post(path: string, body: unknown, cookie?: string): Request {
  const headers = new Headers({ "content-type": "application/json", origin, "x-captcha-response": passToken });
  headers.set("cf-connecting-ip", `198.51.100.${(ip++ % 250) + 1}`);
  if (cookie) headers.set("cookie", cookie);
  return new Request(`${origin}/admin/api/auth${path}`, { method: "POST", headers, body: JSON.stringify(body) });
}

function cookieHeader(response: Response): string {
  return response.headers
    .getSetCookie()
    .map((c) => c.split(";")[0])
    .filter((c) => !/=$/.test(c ?? ""))
    .join("; ");
}

function base32Bytes(text: string): Uint8Array {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  let bits = "";
  for (const ch of text.replace(/=+$/, "")) bits += alphabet.indexOf(ch).toString(2).padStart(5, "0");
  const out = new Uint8Array(Math.floor(bits.length / 8));
  for (let i = 0; i < out.length; i++) out[i] = parseInt(bits.slice(i * 8, i * 8 + 8), 2);
  return out;
}

let counter = 0;
/** An enrolled, signed-in staff member: their handle and staff request headers. */
async function signedInStaff(): Promise<{ handle: string; headers: Headers }> {
  const handle = `viewer-${++counter}`;
  const email = `${handle}@example.test`;
  const link = await createStaffAccount(db, { handle, email, operator: "operator-one" });
  const setup = await startStaffEnrollment(staff(), db, link.token);
  const code = () => createOTP(base32Bytes(setup.setupKey), { digits: 6, period: 30 }).totp();
  await completeStaffEnrollment(staff(), db, { token: link.token, password, code: await code() }, staffSecret);
  const first = await staff().handler(post("/sign-in/email", { email, password }));
  const second = await staff().handler(post("/two-factor/verify-totp", { code: await code() }, cookieHeader(first)));
  expect(second.status).toBe(200);
  return { handle, headers: new Headers({ cookie: cookieHeader(second) }) };
}

describe("finding whom to view (staffView.start)", () => {
  it("lets staff look a parent up by email, case-insensitively, with the children by nickname only", async () => {
    const target = await findStaffViewTarget({ db, actor: { kind: "admin", staffId: "viewer-x" } }, { email: " PARENT-A@example.test " });
    expect(target).toMatchObject({ parentUserId: ids.parentA, familyId: ids.famA, emailVerified: true, hasVpc: true });
    expect(target.children.map((c) => c.nickname).sort()).toEqual(["Kid A", "Kid S"]);
    expect(Object.keys(target.children[0] ?? {}).sort()).toEqual(["ageBand", "childProfileId", "nickname"]);
  });

  it("denies a parent, a child and another family's parent, and an unknown email looks the same as a refusal", async () => {
    for (const actor of [actors.parentA, actors.childA, actors.parentC]) {
      await expect(findStaffViewTarget({ db, actor }, { email: "parent-a@example.test" })).rejects.toEqual(new AccessDeniedError("staff_only"));
      await expect(findStaffViewTarget({ db, actor }, { parentUserId: ids.parentA })).rejects.toEqual(new AccessDeniedError("staff_only"));
    }
    await expect(findStaffViewTarget({ db, actor: { kind: "admin", staffId: "viewer-x" } }, { email: "nobody@example.test" })).rejects.toEqual(
      new AccessDeniedError("not_found"),
    );
    await expect(findStaffViewTarget({ db, actor: { kind: "admin", staffId: "viewer-x" } }, { email: "not an email" })).rejects.toBeInstanceOf(InvalidInputError);
    // By ID, as the result page looks it up: the same target, and another family's parent is just another lookup (staff only).
    expect(await findStaffViewTarget({ db, actor: { kind: "admin", staffId: "viewer-x" } }, { parentUserId: ids.parentB })).toMatchObject({ familyId: ids.famB });
  });
});

describe("starting a view", () => {
  it("needs a staff session, a reason of 10 characters or more, a verified parent and a child of that family", async () => {
    const { headers } = await signedInStaff();
    await expect(startStaffView(staff(), db, new Headers(), { parentUserId: ids.parentA, childProfileId: null, reason })).rejects.toBeInstanceOf(InvalidInputError);
    await expect(startStaffView(staff(), db, headers, { parentUserId: ids.parentA, childProfileId: null, reason: "  short  " })).rejects.toEqual(
      new InvalidInputError("reason"),
    );
    await expect(startStaffView(staff(), db, headers, { parentUserId: "parent-unknown", childProfileId: null, reason })).rejects.toEqual(
      new AccessDeniedError("not_found"),
    );
    await expect(startStaffView(staff(), db, headers, { parentUserId: ids.parentC, childProfileId: null, reason })).rejects.toEqual(new InvalidInputError("parent"));
    // Cross-family: another family's child under parent A.
    await expect(startStaffView(staff(), db, headers, { parentUserId: ids.parentA, childProfileId: ids.childB, reason })).rejects.toEqual(new InvalidInputError("child"));
    // A family without VPC: no kid screens to view.
    await expect(startStaffView(staff(), db, headers, { parentUserId: ids.parentN, childProfileId: null, reason })).resolves.toHaveProperty("token");
  });

  it("stores the reason and only the token's hash, and a new view replaces the staff session's open one", async () => {
    const { handle, headers } = await signedInStaff();
    const first = await startStaffView(staff(), db, headers, { parentUserId: ids.parentA, childProfileId: null, reason });
    const second = await startStaffView(staff(), db, headers, { parentUserId: ids.parentA, childProfileId: ids.childA, reason: "Synthetic ticket 0002, kid screens" });
    const rows = await db.select().from(staffViewSession).where(eq(staffViewSession.staffHandle, handle));
    expect(rows).toHaveLength(2);
    expect(JSON.stringify(rows)).not.toContain(first.token);
    expect(JSON.stringify(rows)).not.toContain(second.token);
    expect(rows.find((r) => r.childProfileId === null)).toMatchObject({ endReason: "replaced", tokenHash: null, reason });
    expect(await resolveStaffView(db, first.token)).toBeNull();
    expect(await resolveStaffView(db, second.token)).toMatchObject({ viewing: "child", childNickname: "Kid A", parent: null, staffHandle: handle });
  });
});

describe("the view itself is view-only", () => {
  it("resolves to the parent with the mark and no PIN; reads work, writes are denied view_only", async () => {
    const { handle, headers } = await signedInStaff();
    const { token } = await startStaffView(staff(), db, headers, { parentUserId: ids.parentA, childProfileId: null, reason });
    const view = await resolveStaffView(db, token);
    expect(view?.parent).toMatchObject({ kind: "parent", parentUserId: ids.parentA, familyId: ids.famA, grownUpPinVerified: false, staffView: { staffId: handle } });
    const ctx = { db, actor: view?.parent ?? actors.parentA };
    expect((await listPages(ctx, ids.bookA)).length).toBeGreaterThan(0);
    await expect(updatePageText(ctx, ids.childPage, "Synthetic overwrite")).rejects.toEqual(new AccessDeniedError("view_only"));
    // The denial is filed as staff, under no family, so the parent's audit view never shows it.
    const [denial] = await db.select().from(auditLog).where(eq(auditLog.actorId, handle));
    expect(denial).toMatchObject({ actorType: "staff", familyId: null, action: "authz.denied" });
  });

  it("resolves a child view to the child with the mark; the child's own page can't be written", async () => {
    const { headers } = await signedInStaff();
    const { token } = await startStaffView(staff(), db, headers, { parentUserId: ids.parentA, childProfileId: ids.childA, reason });
    const view = await resolveStaffView(db, token);
    expect(view?.child).toMatchObject({ kind: "child", childProfileId: ids.childA, familyId: ids.famA });
    const actor = view?.child ?? actors.childA;
    await expect(updatePageText({ db, actor }, ids.childPage, "Synthetic overwrite")).rejects.toEqual(new AccessDeniedError("view_only"));
    // The same child, signed in for real, may write that page.
    await expect(updatePageText({ db, actor: actors.childA }, ids.childPage, "Synthetic child text")).resolves.toBeDefined();
  });

  it("can't read another family's book", async () => {
    const { headers } = await signedInStaff();
    const { token } = await startStaffView(staff(), db, headers, { parentUserId: ids.parentA, childProfileId: null, reason });
    const actor = (await resolveStaffView(db, token))?.parent ?? actors.parentA;
    await expect(listPages({ db, actor }, "book-of-another-family")).rejects.toBeInstanceOf(AccessDeniedError);
  });
});

describe("ending a view and the page trail", () => {
  it("records plain paths only, then Exit ends the view for good", async () => {
    const { headers } = await signedInStaff();
    const { token } = await startStaffView(staff(), db, headers, { parentUserId: ids.parentA, childProfileId: null, reason });
    expect(await recordStaffViewPage(db, token, "/books/book-a/pages/1?history=1#top")).toBe(true);
    expect(await recordStaffViewPage(db, token, "https://elsewhere.example.test/x")).toBe(false);
    expect(await recordStaffViewPage(db, token, "//elsewhere.example.test")).toBe(false);
    expect(await recordStaffViewPage(db, "not-a-token", "/family")).toBe(false);
    const view = await resolveStaffView(db, token);
    const pages = await db.select({ path: staffViewPage.path }).from(staffViewPage).where(eq(staffViewPage.viewId, view?.viewId ?? ""));
    expect(pages).toEqual([{ path: "/books/book-a/pages/1" }]);

    expect(await endStaffView(db, token)).toBe(true);
    expect(await endStaffView(db, token)).toBe(false);
    expect(await resolveStaffView(db, token)).toBeNull();
    expect(await recordStaffViewPage(db, token, "/family")).toBe(false);
    const [row] = await db.select().from(staffViewSession).where(eq(staffViewSession.id, view?.viewId ?? ""));
    expect(row).toMatchObject({ endReason: "exit", tokenHash: null });
  });

  it("ends when the staff session ends or the account is disabled", async () => {
    const { handle, headers } = await signedInStaff();
    const { token } = await startStaffView(staff(), db, headers, { parentUserId: ids.parentA, childProfileId: null, reason });
    await disableStaffAccount(db, { handle, operator: "operator-one" });
    expect(await resolveStaffView(db, token)).toBeNull();
    const [row] = await db.select().from(staffViewSession).where(eq(staffViewSession.staffHandle, handle));
    expect(row).toMatchObject({ endReason: "staff_session_ended", tokenHash: null });
  });

  it("the nightly sweep closes views whose staff session expired and deletes views ended over a year ago", async () => {
    const { handle, headers } = await signedInStaff();
    const { token } = await startStaffView(staff(), db, headers, { parentUserId: ids.parentA, childProfileId: null, reason });
    expect(await recordStaffViewPage(db, token, "/family")).toBe(true);
    const [open] = await db.select().from(staffViewSession).where(eq(staffViewSession.staffHandle, handle));
    await db.update(staffAuthSession).set({ expiresAt: new Date(Date.now() - 1) }).where(eq(staffAuthSession.id, open?.staffSessionId ?? ""));
    const result = await purgeStaffAuthRecords({ db, actor: { kind: "system", job: "retention" } });
    expect(result.viewsClosed).toBeGreaterThanOrEqual(1);
    const [closed] = await db.select().from(staffViewSession).where(eq(staffViewSession.id, open?.id ?? ""));
    expect(closed).toMatchObject({ endReason: "staff_session_ended", tokenHash: null });

    await db.update(staffViewSession).set({ endedAt: new Date(Date.now() - 366 * 86_400_000) }).where(eq(staffViewSession.id, open?.id ?? ""));
    const later = await purgeStaffAuthRecords({ db, actor: { kind: "system", job: "retention" } });
    expect(later.views).toBeGreaterThanOrEqual(1);
    expect(await db.select().from(staffViewSession).where(eq(staffViewSession.id, open?.id ?? ""))).toEqual([]);
    expect(await db.select().from(staffViewPage).where(eq(staffViewPage.viewId, open?.id ?? ""))).toEqual([]);
  });

  it("a staff handle that viewed a family is never reused", async () => {
    const { handle } = await signedInStaff();
    await db.insert(staffViewSession).values({
      staffUserId: "gone",
      staffHandle: "former-viewer",
      staffSessionId: "gone",
      familyId: ids.famA,
      parentUserId: ids.parentA,
      reason,
      startedAt: new Date(),
      endedAt: new Date(),
      endReason: "exit",
    });
    expect(handle).toMatch(/^viewer-/);
    await expect(createStaffAccount(db, { handle: "former-viewer", email: "former-viewer@example.test", operator: "operator-one" })).rejects.toThrow();
  });
});
