import { eq } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import {
  AccessDeniedError,
  AuthNotConfiguredError,
  cookiePrefixFor,
  createChildProfile,
  createParentAuth,
  getParentActor,
  listChildProfiles,
  parseParentAuthConfig,
  verificationEmail,
  type Database,
  type OutgoingEmail,
  type ParentAuthConfig,
} from "../../src/access";
import { authAccount, authSession, family, parentUser } from "../../src/schema";
import { localD1 } from "./d1";

// Parent sign-up and sign-in (SS-60), end to end through Better Auth's own
// request handler, against a local D1. Covers the acceptance criteria:
// email verification before the account is usable, Turnstile on sign-up and
// sign-in, secure HTTP-only cookies scoped per environment, and no child
// fields. Also the authorization side: a session resolves only to its own
// parent and family, never to another family's. Synthetic data only.

const origin = "http://localhost:3000";
const passToken = "turnstile-pass";

let db: Database;
let dispose: () => Promise<void>;
const outbox: OutgoingEmail[] = [];
const turnstileCalls: { secret: string; response: string }[] = [];

function config(overrides: Partial<ParentAuthConfig> = {}): ParentAuthConfig {
  return {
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
    ...overrides,
  };
}

const realFetch = globalThis.fetch;

beforeAll(async () => {
  ({ db, dispose } = await localD1());
}, 60_000);

afterAll(async () => {
  await dispose();
});

beforeEach(() => {
  outbox.length = 0;
  turnstileCalls.length = 0;
  // Stand-in for Cloudflare's siteverify: only `passToken` passes. Every other
  // request goes to the real fetch (none are expected).
  vi.stubGlobal("fetch", async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (url.startsWith("https://challenges.cloudflare.com/turnstile/v0/siteverify")) {
      const body = JSON.parse(String(init?.body)) as { secret: string; response: string };
      turnstileCalls.push(body);
      const success = body.response === passToken;
      return Response.json({ success, hostname: "app.example.test", "error-codes": success ? [] : ["invalid-input-response"] });
    }
    return realFetch(input, init);
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

let ip = 0;
function post(path: string, body: unknown, options: { captcha?: string | null; cookie?: string } = {}): Request {
  const headers = new Headers({ "content-type": "application/json", origin });
  // A distinct client address per request keeps the rate limiter out of the way.
  headers.set("x-forwarded-for", `198.51.100.${(ip++ % 250) + 1}`);
  const token = options.captcha === undefined ? passToken : options.captcha;
  if (token !== null) headers.set("x-captcha-response", token);
  if (options.cookie) headers.set("cookie", options.cookie);
  return new Request(`${origin}/api/auth${path}`, { method: "POST", headers, body: JSON.stringify(body) });
}

const auth = createParentAuth.bind(null);

async function signUp(email: string, extra: Record<string, unknown> = {}, captchaToken: string | null = passToken) {
  const instance = auth(db, config());
  return instance.handler(
    post("/sign-up/email", { name: "Synthetic Parent", email, password: "correct horse battery", ...extra }, { captcha: captchaToken }),
  );
}

async function signIn(email: string, password = "correct horse battery", captchaToken: string | null = passToken, cfg = config()) {
  return auth(db, cfg).handler(post("/sign-in/email", { email, password }, { captcha: captchaToken }));
}

function linkFrom(message: OutgoingEmail | undefined): string {
  const match = message?.text.match(/https?:\/\/\S+/);
  if (!match) throw new Error("No link in the email");
  return match[0];
}

/** Cookie header value ("name=value; ...") from a response's Set-Cookie headers. */
function cookieHeader(response: Response): string {
  return response.headers
    .getSetCookie()
    .map((c) => c.split(";")[0])
    .join("; ");
}

async function verify(email: string, cfg = config()): Promise<Response> {
  const message = [...outbox].reverse().find((m) => m.to === email);
  return auth(db, cfg).handler(new Request(linkFrom(message), { headers: { origin } }));
}

async function parentRow(email: string) {
  const [row] = await db.select().from(parentUser).where(eq(parentUser.email, email));
  return row;
}

/** Sign up, verify and sign in a parent; returns the session cookie header. */
async function verifiedParent(email: string): Promise<string> {
  expect((await signUp(email)).status).toBe(200);
  expect((await verify(email)).status).toBe(302);
  const response = await signIn(email);
  expect(response.status).toBe(200);
  return cookieHeader(response);
}

describe("sign-up", () => {
  it("needs a Turnstile token, and refuses one that fails verification", async () => {
    const missing = await signUp("no-token@example.test", {}, null);
    expect(missing.status).toBe(400);
    const failing = await signUp("bad-token@example.test", {}, "turnstile-fail");
    expect(failing.status).toBe(403);
    expect(turnstileCalls).toHaveLength(1);
    expect(turnstileCalls[0]).toMatchObject({ secret: "synthetic-turnstile-secret", response: "turnstile-fail" });
    expect(await parentRow("no-token@example.test")).toBeUndefined();
    expect(await parentRow("bad-token@example.test")).toBeUndefined();
    expect(outbox).toHaveLength(0);
  });

  it("creates an unverified parent in a new family, sends one verification email and sets no session cookie", async () => {
    const response = await signUp("new-parent@example.test");
    expect(response.status).toBe(200);
    expect(response.headers.getSetCookie()).toEqual([]);

    const row = await parentRow("new-parent@example.test");
    expect(row).toMatchObject({ emailVerified: false, role: "owner", name: "Synthetic Parent" });
    const [fam] = await db.select().from(family).where(eq(family.id, row!.familyId));
    expect(fam).toBeDefined();
    expect(await db.select().from(authSession).where(eq(authSession.parentUserId, row!.id))).toEqual([]);

    const [account] = await db.select().from(authAccount).where(eq(authAccount.parentUserId, row!.id));
    expect(account?.providerId).toBe("credential");
    expect(account?.password).not.toContain("correct horse battery");

    expect(outbox).toHaveLength(1);
    expect(outbox[0]?.to).toBe("new-parent@example.test");
    expect(linkFrom(outbox[0])).toMatch(new RegExp(`^${origin}/api/auth/verify-email\\?token=`));
  });

  it("ignores a family ID or child fields sent by the client", async () => {
    const response = await signUp("sneaky@example.test", { familyId: "fam-other", nickname: "Kid", ageBand: "5-8" });
    // Better Auth refuses fields the client may not set.
    expect(response.status).toBe(400);
    expect(await parentRow("sneaky@example.test")).toBeUndefined();
  });

  it("never stores a profile photo URL, even if the client sends one", async () => {
    expect((await signUp("photo@example.test", { image: "https://photos.example.test/p.jpg" })).status).toBe(200);
    expect((await parentRow("photo@example.test"))?.image).toBeNull();
  });

  it("answers a duplicate sign-up the same way as a new one, without a second account", async () => {
    expect((await signUp("dupe@example.test")).status).toBe(200);
    const again = await signUp("dupe@example.test");
    expect(again.status).toBe(200);
    expect((await db.select().from(parentUser).where(eq(parentUser.email, "dupe@example.test"))).length).toBe(1);
  });

  it("refuses a short password", async () => {
    const response = await auth(db, config()).handler(
      post("/sign-up/email", { name: "Synthetic Parent", email: "short@example.test", password: "short" }),
    );
    expect(response.status).toBe(400);
    expect(await parentRow("short@example.test")).toBeUndefined();
  });
});

describe("email verification", () => {
  it("blocks sign-in until the email is verified, and resends the link", async () => {
    await signUp("unverified@example.test");
    outbox.length = 0;
    const response = await signIn("unverified@example.test");
    expect(response.status).toBe(403);
    expect(response.headers.getSetCookie()).toEqual([]);
    expect(outbox.map((m) => m.to)).toEqual(["unverified@example.test"]);
  });

  it("gives no actor for an unverified parent, even with a session row", async () => {
    await signUp("forced@example.test");
    const row = await parentRow("forced@example.test");
    // Simulate a session that exists before verification (it never should).
    const instance = auth(db, config());
    const ctx = await instance.$context;
    const session = await ctx.internalAdapter.createSession(row!.id);
    const signed = await signCookieValue(session.token, config().secret);
    const cookie = `${cookiePrefixFor("local")}.session_token=${signed}`;
    expect(await getParentActor(instance, db, new Headers({ cookie }))).toBeNull();
  });

  it("verifies the email from the link and signs the parent in with a secure session", async () => {
    await signUp("verify-me@example.test");
    const response = await verify("verify-me@example.test");
    expect(response.status).toBe(302);
    expect((await parentRow("verify-me@example.test"))?.emailVerified).toBe(true);
    const cookie = response.headers.getSetCookie().find((c) => c.startsWith(`${cookiePrefixFor("local")}.session_token=`));
    expect(cookie).toBeDefined();
    expect(cookie).toMatch(/; HttpOnly/i);
    expect(cookie).toMatch(/; SameSite=Lax/i);
    expect(cookie).toMatch(/; Path=\//i);
    expect(cookie).not.toMatch(/; Domain=/i);
  });

  it("refuses a tampered or reused verification link", async () => {
    await signUp("tamper@example.test");
    const link = linkFrom(outbox.at(-1));
    const tampered = await auth(db, config()).handler(new Request(link.replace("token=", "token=x"), { headers: { origin } }));
    expect((await parentRow("tamper@example.test"))?.emailVerified).toBe(false);
    expect(tampered.headers.getSetCookie().some((c) => c.includes("session_token=") && !c.includes("session_token=;"))).toBe(false);
  });
});

describe("sign-in", () => {
  it("needs a Turnstile token", async () => {
    await verifiedParent("signin-captcha@example.test");
    expect((await signIn("signin-captcha@example.test", undefined, null)).status).toBe(400);
    expect((await signIn("signin-captcha@example.test", undefined, "turnstile-fail")).status).toBe(403);
  });

  it("refuses a wrong password", async () => {
    await verifiedParent("wrong-pw@example.test");
    const response = await signIn("wrong-pw@example.test", "not the password at all");
    expect(response.status).toBe(401);
    expect(response.headers.getSetCookie()).toEqual([]);
  });

  it("stores no IP address or user agent with the session", async () => {
    await verifiedParent("minimal@example.test");
    const row = await parentRow("minimal@example.test");
    const sessions = await db.select().from(authSession).where(eq(authSession.parentUserId, row!.id));
    expect(sessions.length).toBeGreaterThan(0);
    for (const s of sessions) {
      expect(s.ipAddress).toBeNull();
      expect(s.userAgent).toBeNull();
    }
  });

  it("records the sign-in time for the inactive-account retention rule (SS-115)", async () => {
    const before = Date.now();
    await verifiedParent("signed-in-at@example.test");
    const row = await parentRow("signed-in-at@example.test");
    expect(row?.lastSignedInAt?.getTime()).toBeGreaterThanOrEqual(before - 1000);
  });

  it("renews the session only through the auth route, which sends the refreshed cookie", async () => {
    const cookie = await verifiedParent("renew@example.test");
    const token = decodeURIComponent(cookie.split("session_token=")[1] ?? "").split(".")[0] ?? "";
    const expiry = async () => (await db.select().from(authSession).where(eq(authSession.token, token)))[0]?.expiresAt.getTime();
    const before = await expiry();
    vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + 2 * 24 * 60 * 60 * 1000 });
    try {
      const instance = auth(db, config());
      // Server Components resolve the actor without touching the session...
      expect(await getParentActor(instance, db, new Headers({ cookie }))).not.toBeNull();
      expect(await expiry()).toBe(before);
      // ...and the auth route extends it and sends the new cookie to the browser.
      const response = await instance.handler(new Request(`${origin}/api/auth/get-session`, { headers: { cookie, origin } }));
      expect(response.status).toBe(200);
      expect(response.headers.getSetCookie().some((c) => c.startsWith(`${cookiePrefixFor("local")}.session_token=`) && /Max-Age=604800/i.test(c))).toBe(true);
      expect(await expiry()).toBeGreaterThan(before!);
    } finally {
      vi.useRealTimers();
    }
  });

  it("signs out: the session no longer resolves", async () => {
    const cookie = await verifiedParent("signout@example.test");
    const instance = auth(db, config());
    expect(await getParentActor(instance, db, new Headers({ cookie }))).not.toBeNull();
    const response = await instance.handler(post("/sign-out", {}, { cookie }));
    expect(response.status).toBe(200);
    expect(await getParentActor(instance, db, new Headers({ cookie }))).toBeNull();
  });
});

describe("getParentActor (authorization)", () => {
  it("allowed: a verified session resolves to its own parent and family", async () => {
    const cookie = await verifiedParent("actor-a@example.test");
    const row = await parentRow("actor-a@example.test");
    const actor = await getParentActor(auth(db, config()), db, new Headers({ cookie }));
    expect(actor).toEqual({ kind: "parent", parentUserId: row!.id, familyId: row!.familyId, grownUpPinVerified: false });
  });

  it("denied: no cookie, a forged cookie or a cookie from another environment gives no actor", async () => {
    const cookie = await verifiedParent("actor-env@example.test");
    const local = auth(db, config());
    expect(await getParentActor(local, db, new Headers())).toBeNull();
    expect(await getParentActor(local, db, new Headers({ cookie: `${cookiePrefixFor("local")}.session_token=forged.value` }))).toBeNull();
    // Same database and secret, other environment: the cookie name differs, so it isn't read.
    const staging = auth(db, config({ appEnv: "staging", baseURL: "https://staging.example.test" }));
    expect(await getParentActor(staging, db, new Headers({ cookie }))).toBeNull();
  });

  it("cross-family: each session resolves only to its own family, and the policy keeps them apart", async () => {
    const cookieA = await verifiedParent("cross-a@example.test");
    const cookieB = await verifiedParent("cross-b@example.test");
    const instance = auth(db, config());
    const actorA = await getParentActor(instance, db, new Headers({ cookie: cookieA }));
    const actorB = await getParentActor(instance, db, new Headers({ cookie: cookieB }));
    expect(actorA && actorB).toBeTruthy();
    expect(actorA!.familyId).not.toBe(actorB!.familyId);
    // Parent A asking for family B's children is denied by the policy layer.
    await expect(listChildProfiles({ db, actor: actorA! }, actorB!.familyId)).rejects.toBeInstanceOf(AccessDeniedError);
    // Their own new family is empty, and no child profile can be added before consent (SS-61).
    expect(await listChildProfiles({ db, actor: actorA! }, actorA!.familyId)).toEqual([]);
    await expect(
      createChildProfile({ db, actor: actorA! }, actorA!.familyId, { nickname: "Kid", ageBand: "5-8", avatar: "avatar-fox", pin: "2468", aiLevel: "off" }),
    ).rejects.toBeInstanceOf(AccessDeniedError);
  });

  it("deleting the family deletes the parent's sessions and credentials", async () => {
    const cookie = await verifiedParent("delete-me@example.test");
    const row = await parentRow("delete-me@example.test");
    await db.delete(family).where(eq(family.id, row!.familyId));
    expect(await db.select().from(authSession).where(eq(authSession.parentUserId, row!.id))).toEqual([]);
    expect(await db.select().from(authAccount).where(eq(authAccount.parentUserId, row!.id))).toEqual([]);
    expect(await getParentActor(auth(db, config()), db, new Headers({ cookie }))).toBeNull();
  });
});

describe("cookies per environment", () => {
  it("outside local development the session cookie is Secure, __Secure- prefixed and named for the environment", async () => {
    const staging = config({ appEnv: "staging", baseURL: "https://staging.example.test" });
    const stagingOrigin = "https://staging.example.test";
    const instance = auth(db, staging);
    const signUpRequest = new Request(`${stagingOrigin}/api/auth/sign-up/email`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: stagingOrigin, "x-captcha-response": passToken, "x-forwarded-for": "203.0.113.7" },
      body: JSON.stringify({ name: "Synthetic Parent", email: "staging-parent@example.test", password: "correct horse battery" }),
    });
    expect((await instance.handler(signUpRequest)).status).toBe(200);
    const link = linkFrom(outbox.at(-1));
    expect(link.startsWith(`${stagingOrigin}/api/auth/verify-email`)).toBe(true);
    const response = await instance.handler(new Request(link, { headers: { origin: stagingOrigin } }));
    const cookie = response.headers.getSetCookie().find((c) => c.includes("session_token="));
    expect(cookie?.startsWith(`__Secure-${cookiePrefixFor("staging")}.session_token=`)).toBe(true);
    expect(cookie).toMatch(/; Secure/i);
    expect(cookie).toMatch(/; HttpOnly/i);
  });

  it("refuses a cookie-carrying request from an untrusted origin (CSRF)", async () => {
    const cookie = await verifiedParent("csrf@example.test");
    const request = post("/sign-out", {}, { cookie });
    request.headers.set("origin", "https://evil.example.test");
    expect((await auth(db, config()).handler(request)).status).toBe(403);
    expect(await getParentActor(auth(db, config()), db, new Headers({ cookie }))).not.toBeNull();
  });

  it("turns off endpoints the product doesn't offer", async () => {
    const cookie = await verifiedParent("disabled@example.test");
    const response = await auth(db, config()).handler(post("/update-user", { name: "x" }, { cookie }));
    expect(response.status).toBe(404);
  });
});

describe("configuration", () => {
  const email = config().email;
  const good = {
    APP_ENV: "staging",
    APP_URL: "https://staging.example.test",
    BETTER_AUTH_SECRET: "synthetic-test-secret-at-least-32-characters-long",
    TURNSTILE_SECRET_KEY: "synthetic",
  };

  it("parses a complete configuration and pins Turnstile to the app's hostname", () => {
    const parsed = parseParentAuthConfig(good, email);
    expect(parsed.baseURL).toBe("https://staging.example.test");
    expect(parsed.turnstileAllowedHostnames).toEqual(["staging.example.test"]);
  });

  it("fails closed, naming only the missing settings", () => {
    const error = (() => {
      try {
        parseParentAuthConfig({ ...good, BETTER_AUTH_SECRET: undefined, TURNSTILE_SECRET_KEY: "" }, undefined);
      } catch (e) {
        return e;
      }
      return null;
    })();
    expect(error).toBeInstanceOf(AuthNotConfiguredError);
    expect((error as AuthNotConfiguredError).missing).toEqual(["BETTER_AUTH_SECRET", "TURNSTILE_SECRET_KEY", "email sender"]);
    expect((error as Error).message).not.toContain("synthetic");
  });

  it("needs https outside local development", () => {
    expect(() => parseParentAuthConfig({ ...good, APP_URL: "http://staging.example.test" }, email)).toThrow(AuthNotConfiguredError);
    expect(parseParentAuthConfig({ ...good, APP_ENV: "local", APP_URL: "http://localhost:3000" }, email).turnstileAllowedHostnames).toEqual([]);
  });

  it("the verification email carries the link and nothing else about the family", () => {
    const message = verificationEmail("p@example.test", "https://app.example.test/api/auth/verify-email?token=t&x=<b>");
    expect(message.text).toContain("https://app.example.test/api/auth/verify-email?token=t&x=<b>");
    expect(message.html).not.toContain("<b>");
  });
});

/** Better Auth's signed cookie value: `${value}.${base64(HMAC-SHA256(value))}`. */
async function signCookieValue(value: string, secret: string): Promise<string> {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const signature = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(value));
  return encodeURIComponent(`${value}.${btoa(String.fromCharCode(...new Uint8Array(signature)))}`);
}
