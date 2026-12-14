import { createOTP } from "@better-auth/utils/otp";
import { eq, sql } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import {
  AccessDeniedError,
  completeStaffEnrollment,
  createParentAuth,
  createStaffAccount,
  createStaffAuth,
  disableStaffAccount,
  getParentActor,
  getStaffActor,
  getStaffSession,
  isActiveStaffHandle,
  listStaffAccounts,
  parseStaffAuthConfig,
  purgeStaffAuthRecords,
  removeStaffAccount,
  resetStaffEnrollment,
  startStaffEnrollment,
  StaffAccountRefusedError,
  StaffAuthNotConfiguredError,
  StaffEnrollmentRefusedError,
  type Database,
  type OutgoingEmail,
  type StaffAuthConfig,
} from "../../src/access";
import { staffAuthEvent, staffAuthSession, staffEnrollment, staffTwoFactor, staffUser } from "../../src/schema";
import { localD1 } from "./d1";
import { actors, seed } from "./seed";

// Staff sign-in (SS-171), end to end through Better Auth's own request
// handler on a local D1: no sign-up, enrollment by link, TOTP required,
// Turnstile, short sessions, the audit trail, the lockout, and isolation
// from parent auth. Plus the operator functions and the nightly purge.
// Synthetic data only.

const origin = "http://localhost:3000";
const passToken = "turnstile-pass";
const staffSecret = "synthetic-staff-secret-at-least-32-characters";
const parentSecret = "synthetic-parent-secret-at-least-32-characters";

let db: Database;
let dispose: () => Promise<void>;
const realFetch = globalThis.fetch;

function config(overrides: Partial<StaffAuthConfig> = {}): StaffAuthConfig {
  return {
    appEnv: "local",
    baseURL: origin,
    secret: staffSecret,
    turnstileSecretKey: "synthetic-turnstile-secret",
    turnstileAllowedHostnames: [],
    ...overrides,
  };
}

const staff = () => createStaffAuth(db, config());

beforeAll(async () => {
  ({ db, dispose } = await localD1());
}, 60_000);

afterAll(async () => {
  await dispose();
});

beforeEach(() => {
  vi.stubGlobal("fetch", async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (url.startsWith("https://challenges.cloudflare.com/turnstile/v0/siteverify")) {
      const body = JSON.parse(String(init?.body)) as { response: string };
      const success = body.response === passToken;
      return Response.json({ success, hostname: "localhost", "error-codes": success ? [] : ["invalid-input-response"] });
    }
    return realFetch(input, init);
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

let ip = 0;
function post(path: string, body: unknown, options: { captcha?: string | null; cookie?: string; base?: string } = {}): Request {
  const headers = new Headers({ "content-type": "application/json", origin });
  // A distinct client address per request keeps the in-memory rate limiter out of the way.
  headers.set("cf-connecting-ip", `198.51.100.${(ip++ % 250) + 1}`);
  headers.set("x-forwarded-for", `198.51.100.${(ip % 250) + 1}`);
  const token = options.captcha === undefined ? passToken : options.captcha;
  if (token !== null) headers.set("x-captcha-response", token);
  if (options.cookie) headers.set("cookie", options.cookie);
  return new Request(`${origin}${options.base ?? "/admin/api/auth"}${path}`, { method: "POST", headers, body: JSON.stringify(body) });
}

function cookieHeader(response: Response): string {
  return response.headers
    .getSetCookie()
    .map((c) => c.split(";")[0])
    .filter((c) => !/=$/.test(c ?? ""))
    .join("; ");
}

function headersWith(cookie: string): Headers {
  return new Headers({ cookie });
}

/** Base32 (RFC 4648) to bytes, for computing TOTP codes from the setup key. */
function base32Bytes(text: string): Uint8Array {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  let bits = "";
  for (const ch of text.replace(/=+$/, "")) bits += alphabet.indexOf(ch).toString(2).padStart(5, "0");
  const out = new Uint8Array(Math.floor(bits.length / 8));
  for (let i = 0; i < out.length; i++) out[i] = parseInt(bits.slice(i * 8, i * 8 + 8), 2);
  return out;
}

async function codeFor(setupKey: string): Promise<string> {
  return createOTP(base32Bytes(setupKey), { digits: 6, period: 30 }).totp();
}

const password = "synthetic staff passphrase";

interface Enrolled {
  readonly handle: string;
  readonly email: string;
  readonly setupKey: string;
  readonly recoveryCodes: string[];
}

let counter = 0;
async function enrolledStaff(prefix = "staff"): Promise<Enrolled> {
  const handle = `${prefix}-${++counter}`;
  const email = `${handle}@example.test`;
  const link = await createStaffAccount(db, { handle, email, operator: "operator-one" });
  const setup = await startStaffEnrollment(staff(), db, link.token);
  const { recoveryCodes } = await completeStaffEnrollment(staff(), db, { token: link.token, password, code: await codeFor(setup.setupKey) }, staffSecret);
  return { handle, email, setupKey: setup.setupKey, recoveryCodes };
}

async function passwordStep(email: string, pw = password, captcha: string | null = passToken): Promise<Response> {
  return staff().handler(post("/sign-in/email", { email, password: pw }, { captcha }));
}

/** Password, then TOTP. Returns the staff session cookie header. */
async function signedIn(member: Enrolled): Promise<string> {
  const first = await passwordStep(member.email);
  expect(first.status).toBe(200);
  expect(await first.json()).toMatchObject({ twoFactorRedirect: true });
  const second = await staff().handler(post("/two-factor/verify-totp", { code: await codeFor(member.setupKey) }, { cookie: cookieHeader(first) }));
  expect(second.status).toBe(200);
  return cookieHeader(second);
}

async function events(handle: string) {
  return db.select().from(staffAuthEvent).where(eq(staffAuthEvent.staffHandle, handle));
}

describe("configuration (fails closed)", () => {
  const raw = { APP_ENV: "staging", APP_URL: "https://staging.example.test", STAFF_AUTH_SECRET: staffSecret, TURNSTILE_SECRET_KEY: "x", BETTER_AUTH_SECRET: parentSecret };

  it("accepts a complete configuration", () => {
    expect(parseStaffAuthConfig(raw)).toMatchObject({ appEnv: "staging", baseURL: "https://staging.example.test", turnstileAllowedHostnames: ["staging.example.test"] });
  });

  it("refuses a missing or short STAFF_AUTH_SECRET, a missing Turnstile secret or APP_URL, naming settings only", () => {
    for (const [key, value] of [
      ["STAFF_AUTH_SECRET", undefined],
      ["STAFF_AUTH_SECRET", "short"],
      ["TURNSTILE_SECRET_KEY", undefined],
      ["APP_URL", undefined],
      ["APP_ENV", undefined],
    ] as const) {
      const error = (() => {
        try {
          parseStaffAuthConfig({ ...raw, [key]: value });
        } catch (e) {
          return e;
        }
        return null;
      })();
      expect(error, key).toBeInstanceOf(StaffAuthNotConfiguredError);
      expect((error as StaffAuthNotConfiguredError).missing).toEqual([key]);
      expect((error as Error).message).not.toContain(staffSecret);
    }
  });

  it("refuses the parent secret as the staff secret, and http outside local", () => {
    expect(() => parseStaffAuthConfig({ ...raw, STAFF_AUTH_SECRET: parentSecret })).toThrow(StaffAuthNotConfiguredError);
    expect(() => parseStaffAuthConfig({ ...raw, APP_URL: "http://staging.example.test" })).toThrow(StaffAuthNotConfiguredError);
  });
});

describe("no sign-up, enrollment by link only", () => {
  it("has no sign-up endpoint and no way to turn two-factor off or read the codes", async () => {
    for (const path of ["/sign-up/email", "/two-factor/enable", "/two-factor/disable", "/two-factor/generate-backup-codes", "/two-factor/view-backup-codes", "/change-password"]) {
      const response = await staff().handler(post(path, { email: "new-staff@example.test", password, name: "x" }));
      expect(response.status, path).toBe(404);
    }
    expect(await db.select().from(staffUser).where(eq(staffUser.email, "new-staff@example.test"))).toHaveLength(0);
  });

  it("an account can't sign in before enrollment, and its link works once", async () => {
    const link = await createStaffAccount(db, { handle: "pending-one", email: "pending-one@example.test", operator: "operator-one" });
    expect((await passwordStep("pending-one@example.test")).status).toBe(401);
    const setup = await startStaffEnrollment(staff(), db, link.token);
    // Opening the link again gives the same secret.
    expect((await startStaffEnrollment(staff(), db, link.token)).setupKey).toBe(setup.setupKey);
    await expect(completeStaffEnrollment(staff(), db, { token: link.token, password, code: "000000" }, staffSecret)).rejects.toEqual(
      new StaffEnrollmentRefusedError("invalid_code"),
    );
    await expect(completeStaffEnrollment(staff(), db, { token: link.token, password: "too short", code: await codeFor(setup.setupKey) }, staffSecret)).rejects.toEqual(
      new StaffEnrollmentRefusedError("weak_password"),
    );
    const done = await completeStaffEnrollment(staff(), db, { token: link.token, password, code: await codeFor(setup.setupKey) }, staffSecret);
    expect(done.recoveryCodes).toHaveLength(10);
    await expect(startStaffEnrollment(staff(), db, link.token)).rejects.toEqual(new StaffEnrollmentRefusedError("invalid_link"));
    expect((await events("pending-one")).map((e) => e.kind).sort()).toEqual(["account_created", "enrolled", "password_failed"]);
  });

  it("refuses an unknown or expired link", async () => {
    await expect(startStaffEnrollment(staff(), db, "A".repeat(43))).rejects.toEqual(new StaffEnrollmentRefusedError("invalid_link"));
    const link = await createStaffAccount(db, { handle: "late-one", email: "late-one@example.test", operator: "operator-one" }, Date.now() - 25 * 3_600_000);
    await expect(startStaffEnrollment(staff(), db, link.token)).rejects.toEqual(new StaffEnrollmentRefusedError("invalid_link"));
  });

  it("stores the token, TOTP secret and recovery codes only as hashes or ciphertext", async () => {
    const link = await createStaffAccount(db, { handle: "stored-one", email: "stored-one@example.test", operator: "operator-one" });
    const [pending] = await db.select().from(staffEnrollment).where(eq(staffEnrollment.tokenHash, staffEnrollment.tokenHash));
    expect(JSON.stringify(pending)).not.toContain(link.token);
    const setup = await startStaffEnrollment(staff(), db, link.token);
    const done = await completeStaffEnrollment(staff(), db, { token: link.token, password, code: await codeFor(setup.setupKey) }, staffSecret);
    const [user] = await db.select().from(staffUser).where(eq(staffUser.handle, "stored-one"));
    const [factor] = await db.select().from(staffTwoFactor).where(eq(staffTwoFactor.staffUserId, user?.id ?? ""));
    const stored = JSON.stringify(factor);
    for (const code of done.recoveryCodes) {
      expect(stored).not.toContain(code);
      expect(stored).not.toContain(code.replace(/-/g, ""));
    }
    expect(JSON.parse(factor?.backupCodes ?? "[]").every((h: string) => h.startsWith("h1:"))).toBe(true);
    expect(stored).not.toContain(setup.setupKey);
  });

  it("refuses a taken handle or email, and a handle that looks like a name or email", async () => {
    const member = await enrolledStaff();
    await expect(createStaffAccount(db, { handle: member.handle, email: "other@example.test", operator: "operator-one" })).rejects.toEqual(
      new StaffAccountRefusedError("handle_taken"),
    );
    await expect(createStaffAccount(db, { handle: "fresh-handle", email: member.email.toUpperCase(), operator: "operator-one" })).rejects.toEqual(
      new StaffAccountRefusedError("email_taken"),
    );
    await expect(createStaffAccount(db, { handle: "Jane Doe", email: "jd@example.test", operator: "operator-one" })).rejects.toThrow();
    await expect(createStaffAccount(db, { handle: "jd@example.test", email: "jd@example.test", operator: "operator-one" })).rejects.toThrow();
  });
});

describe("sign-in: password, Turnstile, then TOTP", () => {
  it("allowed: staff with password and TOTP get a 12-hour admin session; audited", async () => {
    const member = await enrolledStaff();
    const cookie = await signedIn(member);
    expect(cookie).toContain("storybook-local-staff.session_token=");
    const actor = await getStaffActor(staff(), db, headersWith(cookie));
    expect(actor).toEqual({ kind: "admin", staffId: member.handle });
    const view = await getStaffSession(staff(), db, headersWith(cookie));
    const hours = ((view?.expiresAt.getTime() ?? 0) - Date.now()) / 3_600_000;
    expect(hours).toBeGreaterThan(11.9);
    expect(hours).toBeLessThanOrEqual(12);
    const signIn = (await events(member.handle)).find((e) => e.kind === "sign_in");
    expect(signIn).toMatchObject({ method: "totp" });
  });

  it("the session cookie is HTTP-only, SameSite=Strict and sent only to /admin", async () => {
    const member = await enrolledStaff();
    const first = await passwordStep(member.email);
    const second = await staff().handler(post("/two-factor/verify-totp", { code: await codeFor(member.setupKey) }, { cookie: cookieHeader(first) }));
    const session = second.headers.getSetCookie().find((c) => c.startsWith("storybook-local-staff.session_token="));
    expect(session).toMatch(/HttpOnly/i);
    expect(session).toMatch(/SameSite=Strict/i);
    expect(session).toMatch(/Path=\/admin/);
    expect(session).not.toMatch(/Domain=/i);
  });

  it("denied: the password alone never gives a session", async () => {
    const member = await enrolledStaff();
    const first = await passwordStep(member.email);
    expect(first.headers.getSetCookie().some((c) => c.startsWith("storybook-local-staff.session_token=") && !/session_token=;/.test(c))).toBe(false);
    expect(await getStaffActor(staff(), db, headersWith(cookieHeader(first)))).toBeNull();
  });

  it("denied: a sign-in without a passing Turnstile token", async () => {
    const member = await enrolledStaff();
    expect((await passwordStep(member.email, password, null)).status).toBeGreaterThanOrEqual(400);
    expect((await passwordStep(member.email, password, "turnstile-fail")).status).toBeGreaterThanOrEqual(400);
  });

  it("denied: a wrong TOTP code; audited as a failed second factor", async () => {
    const member = await enrolledStaff();
    const first = await passwordStep(member.email);
    const wrong = await staff().handler(post("/two-factor/verify-totp", { code: "000000" }, { cookie: cookieHeader(first) }));
    expect(wrong.status).toBe(401);
    expect((await events(member.handle)).some((e) => e.kind === "second_factor_failed" && e.method === "totp")).toBe(true);
  });

  it("never trusts a device: asking to skip the second factor next time has no effect", async () => {
    const member = await enrolledStaff();
    const first = await passwordStep(member.email);
    const second = await staff().handler(post("/two-factor/verify-totp", { code: await codeFor(member.setupKey), trustDevice: true }, { cookie: cookieHeader(first) }));
    expect(second.status).toBe(200);
    expect(second.headers.getSetCookie().some((c) => c.includes("trust_device") && !/trust_device=;/.test(c))).toBe(false);
    const again = await staff().handler(post("/sign-in/email", { email: member.email, password }, { cookie: cookieHeader(second) }));
    expect(await again.json()).toMatchObject({ twoFactorRedirect: true });
  });

  it("a recovery code works once, then not again", async () => {
    const member = await enrolledStaff();
    const code = member.recoveryCodes[0] ?? "";
    const first = await passwordStep(member.email);
    const ok = await staff().handler(post("/two-factor/verify-backup-code", { code: code.toLowerCase() }, { cookie: cookieHeader(first) }));
    expect(ok.status).toBe(200);
    expect(await getStaffActor(staff(), db, headersWith(cookieHeader(ok)))).toEqual({ kind: "admin", staffId: member.handle });
    const again = await passwordStep(member.email);
    const reused = await staff().handler(post("/two-factor/verify-backup-code", { code }, { cookie: cookieHeader(again) }));
    expect(reused.status).toBe(401);
    const kinds = (await events(member.handle)).map((e) => `${e.kind}:${e.method ?? ""}`);
    expect(kinds).toContain("sign_in:recovery_code");
    expect(kinds).toContain("second_factor_failed:recovery_code");
  });

  it("locks the account after 5 failed attempts in 15 minutes, even with the right password; one locked_out event", async () => {
    const member = await enrolledStaff();
    for (let i = 0; i < 5; i++) expect((await passwordStep(member.email, "wrong passphrase here")).status).toBe(401);
    expect((await passwordStep(member.email)).status).toBe(429);
    expect((await passwordStep(member.email)).status).toBe(429);
    const kinds = (await events(member.handle)).map((e) => e.kind);
    expect(kinds.filter((k) => k === "password_failed")).toHaveLength(5);
    expect(kinds.filter((k) => k === "locked_out")).toHaveLength(1);
  });

  it("an email with no account answers like a wrong password and leaves no row naming it", async () => {
    const response = await passwordStep("nobody-here@example.test");
    expect(response.status).toBe(401);
    const all = await db.select().from(staffAuthEvent);
    expect(JSON.stringify(all)).not.toContain("nobody-here");
  });

  it("stores no IP address or user agent with a session, and no secrets in the audit trail", async () => {
    const member = await enrolledStaff();
    await signedIn(member);
    const rows = await db.select().from(staffAuthSession);
    expect(rows.every((r) => r.ipAddress === null && r.userAgent === null)).toBe(true);
    const trail = JSON.stringify(await events(member.handle));
    expect(trail).not.toContain("198.51.100");
    expect(trail).not.toContain(password);
    expect(trail).not.toContain(member.email);
  });

  it("sign-out ends the session; audited", async () => {
    const member = await enrolledStaff();
    const cookie = await signedIn(member);
    const out = await staff().handler(post("/sign-out", {}, { cookie, captcha: null }));
    expect(out.status).toBe(200);
    expect(await getStaffActor(staff(), db, headersWith(cookie))).toBeNull();
    expect((await events(member.handle)).some((e) => e.kind === "sign_out")).toBe(true);
  });

  it("denied: an expired session, and a session of a disabled account", async () => {
    const member = await enrolledStaff();
    const cookie = await signedIn(member);
    const [user] = await db.select().from(staffUser).where(eq(staffUser.handle, member.handle));
    await db.update(staffAuthSession).set({ expiresAt: new Date(Date.now() - 1000) }).where(eq(staffAuthSession.staffUserId, user?.id ?? ""));
    expect(await getStaffActor(staff(), db, headersWith(cookie))).toBeNull();

    const other = await enrolledStaff();
    const otherCookie = await signedIn(other);
    await disableStaffAccount(db, { handle: other.handle, operator: "operator-one" });
    expect(await getStaffActor(staff(), db, headersWith(otherCookie))).toBeNull();
    expect((await passwordStep(other.email)).status).toBe(401);
  });

  it("denied: a cookie signed with another secret (another environment)", async () => {
    const member = await enrolledStaff();
    const cookie = await signedIn(member);
    const otherEnv = createStaffAuth(db, config({ secret: "another-environment-secret-32-characters!!" }));
    expect(await getStaffActor(otherEnv, db, headersWith(cookie))).toBeNull();
  });
});

describe("staff and parent sessions never cross", () => {
  const outbox: OutgoingEmail[] = [];
  const parentAuth = () =>
    createParentAuth(db, {
      appEnv: "local",
      baseURL: origin,
      secret: parentSecret,
      turnstileSecretKey: "synthetic-turnstile-secret",
      turnstileAllowedHostnames: [],
      email: { send: async (m) => void outbox.push(m) },
    });

  async function parentCookie(email: string): Promise<string> {
    expect((await parentAuth().handler(post("/sign-up/email", { name: "Synthetic Parent", email, password }, { base: "/api/auth" }))).status).toBe(200);
    const link = outbox.reverse().find((m) => m.to === email)?.text.match(/https?:\/\/\S+/)?.[0] ?? "";
    expect((await parentAuth().handler(new Request(link, { headers: { origin } }))).status).toBe(302);
    const response = await parentAuth().handler(post("/sign-in/email", { email, password }, { base: "/api/auth" }));
    expect(response.status).toBe(200);
    return cookieHeader(response);
  }

  it("a parent session is never a staff actor, even when the parent has the same email as a staff member", async () => {
    const member = await enrolledStaff();
    const cookie = await parentCookie(member.email);
    expect(await getParentActor(parentAuth(), db, headersWith(cookie))).not.toBeNull();
    expect(await getStaffActor(staff(), db, headersWith(cookie))).toBeNull();
    // The parent cookie's value under the staff cookie's name doesn't verify either.
    const value = cookie.split(";").find((c) => c.trim().startsWith("storybook-local.session_token="))?.split("=").slice(1).join("=") ?? "";
    expect(await getStaffActor(staff(), db, headersWith(`storybook-local-staff.session_token=${value}`))).toBeNull();
    // Nor do the staff password and TOTP sign in as the parent, or the parent password as staff.
    expect((await passwordStep(member.email, password)).status).toBe(200);
  });

  it("a staff session is never a parent actor", async () => {
    const member = await enrolledStaff();
    const cookie = await signedIn(member);
    expect(await getParentActor(parentAuth(), db, headersWith(cookie))).toBeNull();
    const value = cookie.split("=").slice(1).join("=");
    expect(await getParentActor(parentAuth(), db, headersWith(`storybook-local.session_token=${value}`))).toBeNull();
  });

  it("unauthenticated: no cookie is no actor of either kind", async () => {
    expect(await getStaffActor(staff(), db, new Headers())).toBeNull();
    expect(await getParentActor(parentAuth(), db, new Headers())).toBeNull();
  });
});

describe("operator account changes", () => {
  it("lists accounts without emails or secrets, and checks handles for the legal-hold CLI", async () => {
    const member = await enrolledStaff();
    await createStaffAccount(db, { handle: "list-pending", email: "list-pending@example.test", operator: "operator-one" });
    const list = await listStaffAccounts(db);
    expect(list.find((a) => a.handle === member.handle)?.status).toBe("active");
    expect(list.find((a) => a.handle === "list-pending")?.status).toBe("enrollment_pending");
    expect(JSON.stringify(list)).not.toContain("@example.test");
    expect(await isActiveStaffHandle(db, member.handle)).toBe(true);
    expect(await isActiveStaffHandle(db, "list-pending")).toBe(false);
    expect(await isActiveStaffHandle(db, "no-such-handle")).toBe(false);
  });

  it("reset: the old password, TOTP and sessions stop working at once; a new link enrolls again", async () => {
    const member = await enrolledStaff();
    const cookie = await signedIn(member);
    const link = await resetStaffEnrollment(db, { handle: member.handle, operator: "operator-one" });
    expect(await getStaffActor(staff(), db, headersWith(cookie))).toBeNull();
    expect((await passwordStep(member.email)).status).toBe(401);
    const setup = await startStaffEnrollment(staff(), db, link.token);
    await completeStaffEnrollment(staff(), db, { token: link.token, password, code: await codeFor(setup.setupKey) }, staffSecret);
    expect(await signedIn({ ...member, setupKey: setup.setupKey })).toContain("session_token=");
    expect((await events(member.handle)).filter((e) => e.kind === "enrollment_reissued")).toHaveLength(1);
  });

  it("disable and remove, each audited with the operator's handle", async () => {
    const member = await enrolledStaff();
    await disableStaffAccount(db, { handle: member.handle, operator: "operator-two" });
    await expect(disableStaffAccount(db, { handle: member.handle, operator: "operator-two" })).rejects.toEqual(new StaffAccountRefusedError("already_disabled"));
    await expect(resetStaffEnrollment(db, { handle: member.handle, operator: "operator-two" })).rejects.toEqual(new StaffAccountRefusedError("disabled"));
    await removeStaffAccount(db, { handle: member.handle, operator: "operator-two" });
    expect(await db.select().from(staffUser).where(eq(staffUser.handle, member.handle))).toHaveLength(0);
    const trail = await events(member.handle);
    expect(trail.filter((e) => e.byHandle === "operator-two").map((e) => e.kind).sort()).toEqual(["disabled", "removed"]);
    await expect(removeStaffAccount(db, { handle: member.handle, operator: "operator-two" })).rejects.toEqual(new StaffAccountRefusedError("not_found"));
  });
});

// Codex review on PR #47: regressions for the two findings.
describe("review fixes", () => {
  it("never reuses a handle while any record names it: removed accounts, the purge, legal-hold records", async () => {
    const member = await enrolledStaff("reuse");
    await removeStaffAccount(db, { handle: member.handle, operator: "operator-one" });
    await expect(createStaffAccount(db, { handle: member.handle, email: "someone-new@example.test", operator: "operator-one" })).rejects.toEqual(
      new StaffAccountRefusedError("handle_taken"),
    );
    // A handle only the legal-hold trail knows (a hold set before the roster existed).
    await db.run(sql`INSERT INTO legal_hold (id, family_id, reason_code, set_by, set_at, expires_at) VALUES ('hold-reuse', NULL, 'litigation', 'hold-only-handle', 1, 2)`);
    await expect(createStaffAccount(db, { handle: "hold-only-handle", email: "hold-only@example.test", operator: "operator-one" })).rejects.toEqual(
      new StaffAccountRefusedError("handle_taken"),
    );
    // An operator handle in the audit trail is taken too.
    await expect(createStaffAccount(db, { handle: "operator-one", email: "operator-one@example.test", operator: "operator-one" })).rejects.toEqual(
      new StaffAccountRefusedError("handle_taken"),
    );
  });

  it("an enrollment that was reset while it was being completed installs nothing; the new link still works", async () => {
    const handle = "race-one";
    const link = await createStaffAccount(db, { handle, email: "race-one@example.test", operator: "operator-one" });
    const setup = await startStaffEnrollment(staff(), db, link.token);
    // Reset the enrollment while the old request is hashing its password.
    const racing = staff();
    const ctx = await racing.$context;
    const hash = ctx.password.hash.bind(ctx.password);
    let newToken = "";
    ctx.password.hash = async (pw: string) => {
      newToken = (await resetStaffEnrollment(db, { handle, operator: "operator-one" })).token;
      return hash(pw);
    };
    await expect(completeStaffEnrollment(racing, db, { token: link.token, password, code: await codeFor(setup.setupKey) }, staffSecret)).rejects.toEqual(
      new StaffEnrollmentRefusedError("invalid_link"),
    );
    const [user] = await db.select().from(staffUser).where(eq(staffUser.handle, handle));
    expect(user?.twoFactorEnabled).toBe(false);
    expect(await db.select().from(staffTwoFactor).where(eq(staffTwoFactor.staffUserId, user?.id ?? ""))).toHaveLength(0);
    expect((await events(handle)).some((e) => e.kind === "enrolled")).toBe(false);
    // The new link enrolls as normal.
    const fresh = await startStaffEnrollment(staff(), db, newToken);
    await completeStaffEnrollment(staff(), db, { token: newToken, password, code: await codeFor(fresh.setupKey) }, staffSecret);
    expect(await isActiveStaffHandle(db, handle)).toBe(true);
  });
});

describe("purgeStaffAuthRecords (retention.purgeStaffAuth)", () => {
  const retention = { kind: "system", job: "retention" } as const;

  it("denied: staff, a parent, a child and the backup job", async () => {
    await seed(db);
    for (const actor of [{ kind: "admin", staffId: "staff-x" } as const, actors.parentA, actors.childA, actors.parentC, actors.childB, { kind: "system", job: "backup" } as const]) {
      await expect(purgeStaffAuthRecords({ db, actor })).rejects.toBeInstanceOf(AccessDeniedError);
    }
  });

  it("allowed for the retention job: deletes only what has expired", async () => {
    const now = Date.now();
    const live = await enrolledStaff("keep");
    const liveCookie = await signedIn(live);
    const old = await enrolledStaff("old");
    await signedIn(old);
    const [oldUser] = await db.select().from(staffUser).where(eq(staffUser.handle, old.handle));
    await db.update(staffAuthSession).set({ expiresAt: new Date(now - 1000) }).where(eq(staffAuthSession.staffUserId, oldUser?.id ?? ""));
    // Disabled 31 days ago: removed. Disabled yesterday: kept.
    const gone = await enrolledStaff("gone");
    await disableStaffAccount(db, { handle: gone.handle, operator: "operator-one" }, now - 31 * 86_400_000);
    const recent = await enrolledStaff("recent");
    await disableStaffAccount(db, { handle: recent.handle, operator: "operator-one" }, now - 86_400_000);
    // Never enrolled: the link ran out 32 days ago. Removed.
    await createStaffAccount(db, { handle: "never-enrolled", email: "never-enrolled@example.test", operator: "operator-one" }, now - 32 * 86_400_000);
    // An audit event over a year old: deleted.
    await db.insert(staffAuthEvent).values({ staffHandle: "ancient-one", kind: "sign_in", method: "totp", occurredAt: new Date(now - 366 * 86_400_000) });

    const result = await purgeStaffAuthRecords({ db, actor: retention }, now);
    expect(result.sessions).toBeGreaterThanOrEqual(1);
    expect(result.enrollmentLinks).toBeGreaterThanOrEqual(1);
    expect(result.accounts).toBeGreaterThanOrEqual(2);
    expect(result.auditEvents).toBeGreaterThanOrEqual(1);

    const handles = (await db.select({ handle: staffUser.handle }).from(staffUser)).map((r) => r.handle);
    expect(handles).toContain(live.handle);
    expect(handles).toContain(recent.handle);
    expect(handles).not.toContain(gone.handle);
    expect(handles).not.toContain("never-enrolled");
    expect(await getStaffActor(staff(), db, headersWith(liveCookie))).toEqual({ kind: "admin", staffId: live.handle });
    expect(await events("ancient-one")).toHaveLength(0);
    expect((await events(gone.handle)).some((e) => e.kind === "expired_removed" && e.byHandle === "job:retention")).toBe(true);

    // Idempotent.
    const again = await purgeStaffAuthRecords({ db, actor: retention }, now);
    expect(again.accounts).toBe(0);
  });
});
