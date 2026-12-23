import { eq } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import {
  createParentAuth,
  deleteFamilyAccount,
  exitKidMode,
  getGrownUpPinStatus,
  getKidModeState,
  getParentActor,
  parseGoogleSignIn,
  parseParentAuthConfig,
  setGrownUpPin,
  type OutgoingEmail,
  type Database,
  type MediaBucket,
  type ParentAuth,
  type ParentAuthConfig,
} from "../../src/access";
import { authAccount, authSession, childProfile, parentUser } from "../../src/schema";
import { localD1 } from "./d1";

// "Continue with Google" for parents (SS-213), end to end through Better
// Auth's request handler on a local D1, with a stand-in for Google's token
// endpoint. Covers what a Google session may do: a new parent gets their own
// empty family, no Google token or photo is kept, an existing password
// account is never taken over, and, once a grown-up PIN is set, the session
// starts locked in kid mode. Synthetic data only.

const origin = "http://localhost:3000";
const passToken = "turnstile-pass";
const google = { clientId: "synthetic-client-id", clientSecret: "synthetic-client-secret" };
const password = "correct horse battery";
const outbox: OutgoingEmail[] = [];

let db: Database;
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
  google,
};

interface GoogleProfile {
  readonly sub: string;
  readonly email: string;
  readonly email_verified?: boolean;
}

/** Who the stand-in Google says signed in. */
let profile: GoogleProfile;

const base64url = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");

function idToken(claims: GoogleProfile): string {
  const now = Math.floor(Date.now() / 1000);
  const payload = {
    iss: "https://accounts.google.com",
    aud: google.clientId,
    iat: now,
    exp: now + 3600,
    name: "Synthetic Google Parent",
    picture: "https://photos.example.test/p.jpg",
    email_verified: true,
    ...claims,
  };
  return `${base64url({ alg: "RS256", kid: "synthetic" })}.${base64url(payload)}.c3ludGhldGlj`;
}

const realFetch = globalThis.fetch;

beforeAll(async () => {
  ({ db, dispose } = await localD1());
  auth = createParentAuth(db, config);
});

afterAll(async () => {
  await dispose();
});

beforeEach(() => {
  outbox.length = 0;
  vi.stubGlobal("fetch", async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (url.startsWith("https://challenges.cloudflare.com/turnstile/v0/siteverify")) {
      const { response } = JSON.parse(String(init?.body)) as { response: string };
      return Response.json({ success: response === passToken, hostname: "app.example.test", "error-codes": [] });
    }
    if (url === "https://oauth2.googleapis.com/token") {
      return Response.json({
        access_token: "synthetic-access-token",
        refresh_token: "synthetic-refresh-token",
        expires_in: 3600,
        scope: "openid email profile",
        token_type: "Bearer",
        id_token: idToken(profile),
      });
    }
    return realFetch(input, init);
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

let ip = 0;
function headersFor(extra: Record<string, string> = {}): Headers {
  return new Headers({ origin, "x-forwarded-for": `198.51.100.${(ip++ % 250) + 1}`, ...extra });
}

function post(path: string, body: unknown, captcha: string | null = passToken): Request {
  const headers = headersFor({ "content-type": "application/json", ...(captcha === null ? {} : { "x-captcha-response": captcha }) });
  return new Request(`${origin}/api/auth${path}`, { method: "POST", headers, body: JSON.stringify(body) });
}

function cookieHeader(response: Response): string {
  return response.headers
    .getSetCookie()
    .map((c) => c.split(";")[0])
    .join("; ");
}

const socialBody = { provider: "google", callbackURL: "/kids/grown-up?from=google", newUserCallbackURL: "/family", errorCallbackURL: "/sign-in" };

/** The whole round trip: start, come back from Google as `as`. Returns where the parent lands and their cookies. */
async function continueWithGoogle(as: GoogleProfile): Promise<{ location: string; cookie: string; setsSession: boolean }> {
  profile = as;
  const start = await auth.handler(post("/sign-in/social", socialBody));
  expect(start.status).toBe(200);
  const { url } = (await start.json()) as { url: string };
  const state = new URL(url).searchParams.get("state") ?? "";
  const back = await auth.handler(
    new Request(`${origin}/api/auth/callback/google?code=synthetic-code&state=${encodeURIComponent(state)}`, {
      headers: headersFor({ cookie: cookieHeader(start) }),
    }),
  );
  expect(back.status).toBe(302);
  const cookie = cookieHeader(back);
  return { location: back.headers.get("location") ?? "", cookie, setsSession: /session_token=[^;]+/.test(cookie) };
}

const h = (cookie: string) => new Headers({ cookie });

async function parentRow(email: string) {
  const [row] = await db.select().from(parentUser).where(eq(parentUser.email, email));
  if (!row) throw new Error("No parent row");
  return row;
}

describe("starting a Google sign-in", () => {
  it("sends the parent to Google with a state, PKCE, basic scopes and the account chooser", async () => {
    const response = await auth.handler(post("/sign-in/social", socialBody));
    const url = new URL(((await response.json()) as { url: string }).url);
    expect(url.origin).toBe("https://accounts.google.com");
    expect(url.searchParams.get("state")).toBeTruthy();
    expect(url.searchParams.get("code_challenge")).toBeTruthy();
    expect(url.searchParams.get("scope")?.split(" ").sort()).toEqual(["email", "openid", "profile"]);
    expect(url.searchParams.get("prompt")).toBe("select_account");
    expect(url.searchParams.get("redirect_uri")).toBe(`${origin}/api/auth/callback/google`);
    expect(url.href).not.toContain(google.clientSecret);
  });

  it("denied: no Turnstile token, or one that fails", async () => {
    expect((await auth.handler(post("/sign-in/social", socialBody, null))).status).toBe(400);
    expect((await auth.handler(post("/sign-in/social", socialBody, "turnstile-fail"))).status).toBe(403);
  });

  it("denied: refused where no Google client is configured", async () => {
    const withoutGoogle = { ...config, google: undefined };
    expect((await createParentAuth(db, withoutGoogle).handler(post("/sign-in/social", socialBody))).status).toBe(404);
  });

  it("denied: other providers, an ID token posted by the client, and a return address on another site", async () => {
    expect((await auth.handler(post("/sign-in/social", { ...socialBody, provider: "github" }))).status).toBeGreaterThanOrEqual(400);
    profile = { sub: "posted", email: "posted@example.test" };
    const posted = await auth.handler(post("/sign-in/social", { ...socialBody, idToken: { token: idToken(profile) } }));
    expect(posted.status).toBeGreaterThanOrEqual(400);
    expect(cookieHeader(posted)).not.toContain("session_token");
    expect((await auth.handler(post("/sign-in/social", { ...socialBody, callbackURL: "https://evil.example.test/" }))).status).toBe(403);
  });
});

describe("coming back from Google", () => {
  it("allowed: a new parent gets a verified account in their own new family, and keeps no Google token or photo", async () => {
    const { location, cookie } = await continueWithGoogle({ sub: "g-new", email: "g-new@example.test" });
    expect(location).toBe("/family");
    const row = await parentRow("g-new@example.test");
    expect(row).toMatchObject({ emailVerified: true, role: "owner", image: null, name: "Synthetic Google Parent" });
    expect(await getParentActor(auth, db, h(cookie))).toEqual({
      kind: "parent",
      parentUserId: row.id,
      familyId: row.familyId,
      grownUpPinVerified: false,
    });
    const accounts = await db.select().from(authAccount).where(eq(authAccount.parentUserId, row.id));
    expect(accounts).toHaveLength(1);
    expect(accounts[0]).toMatchObject({
      providerId: "google",
      accountId: "g-new",
      accessToken: null,
      refreshToken: null,
      idToken: null,
      accessTokenExpiresAt: null,
      scope: null,
      password: null,
    });
  });

  it("cross-family: two Google accounts are two families, and signing in again finds the same one with still no token", async () => {
    await continueWithGoogle({ sub: "g-a", email: "g-a@example.test" });
    const b = await continueWithGoogle({ sub: "g-b", email: "g-b@example.test" });
    const rowA = await parentRow("g-a@example.test");
    const rowB = await parentRow("g-b@example.test");
    expect(rowA.familyId).not.toBe(rowB.familyId);
    expect((await getParentActor(auth, db, h(b.cookie)))?.familyId).toBe(rowB.familyId);

    const again = await continueWithGoogle({ sub: "g-a", email: "g-a@example.test" });
    expect((await getParentActor(auth, db, h(again.cookie)))?.familyId).toBe(rowA.familyId);
    const accounts = await db.select().from(authAccount).where(eq(authAccount.parentUserId, rowA.id));
    expect(accounts).toHaveLength(1);
    expect([accounts[0]?.accessToken, accounts[0]?.refreshToken, accounts[0]?.idToken]).toEqual([null, null, null]);
  });

  it("denied: never signs in to an existing password account with the same email", async () => {
    const email = "g-taken@example.test";
    expect((await auth.handler(post("/sign-up/email", { name: "Synthetic Parent", email, password }))).status).toBe(200);
    const { location, setsSession } = await continueWithGoogle({ sub: "g-taken", email });
    expect(location).toContain("/sign-in?error=account_not_linked");
    expect(setsSession).toBe(false);
    const row = await parentRow(email);
    expect((await db.select().from(authAccount).where(eq(authAccount.parentUserId, row.id))).map((a) => a.providerId)).toEqual(["credential"]);
  });

  it("denied: no session while Google hasn't verified the email", async () => {
    const { location, setsSession } = await continueWithGoogle({ sub: "g-unverified", email: "g-unverified@example.test", email_verified: false });
    expect(location).toContain("/sign-in?error=email_not_verified");
    expect(setsSession).toBe(false);
  });

  it("denied: a made-up state, or one from another browser, gives no session", async () => {
    profile = { sub: "g-csrf", email: "g-csrf@example.test" };
    const start = await auth.handler(post("/sign-in/social", socialBody));
    const state = new URL(((await start.json()) as { url: string }).url).searchParams.get("state") ?? "";
    for (const query of ["code=c&state=made-up", `code=c&state=${encodeURIComponent(state)}`]) {
      const back = await auth.handler(new Request(`${origin}/api/auth/callback/google?${query}`, { headers: headersFor() }));
      expect(back.status).toBe(302);
      expect(back.headers.get("location")).toContain("/sign-in?");
      expect(cookieHeader(back)).not.toMatch(/session_token=[^;]+/);
    }
    expect(await db.select().from(parentUser).where(eq(parentUser.email, "g-csrf@example.test"))).toEqual([]);
  });
});

describe("the grown-up PIN and kid mode for a Google parent", () => {
  async function withPin(sub: string) {
    const as = { sub, email: `${sub}@example.test` };
    const { cookie } = await continueWithGoogle(as);
    expect(await setGrownUpPin(auth, db, h(cookie), { password, pin: "3917" })).toBe("saved");
    return { as, cookie, row: await parentRow(as.email) };
  }

  it("allowed: the first PIN also chooses an account password, which then works like any other", async () => {
    const as = { sub: "g-pin", email: "g-pin@example.test" };
    const { cookie } = await continueWithGoogle(as);
    const actor = await getParentActor(auth, db, h(cookie));
    expect(await getGrownUpPinStatus({ db, actor: actor! }, actor!.familyId)).toEqual({ isSet: false, unlocked: false, needsPassword: true });
    expect(await setGrownUpPin(auth, db, h(cookie), { password: "short", pin: "3917" })).toBe("weak_password");
    expect(await setGrownUpPin(auth, db, h(cookie), { password, pin: "3917" })).toBe("saved");
    expect(await getGrownUpPinStatus({ db, actor: actor! }, actor!.familyId)).toMatchObject({ isSet: true, needsPassword: false });

    // A forgotten PIN: sign in with the password, then replace it.
    const signIn = await auth.handler(post("/sign-in/email", { email: as.email, password }));
    expect(signIn.status).toBe(200);
    expect(await getParentActor(auth, db, h(cookieHeader(signIn)))).not.toBeNull();
    expect(await setGrownUpPin(auth, db, h(cookieHeader(signIn)), { password: "not the password", pin: "5082" })).toBe("wrong_password");
    expect(await setGrownUpPin(auth, db, h(cookieHeader(signIn)), { password, pin: "5082" })).toBe("saved");
  });

  it("denied: with a PIN but no password, nobody can choose a password to replace the PIN", async () => {
    const { cookie, row } = await withPin("g-nopw");
    await db.delete(authAccount).where(eq(authAccount.password, (await db.select().from(authAccount).where(eq(authAccount.parentUserId, row.id))).find((a) => a.password)!.password!));
    expect(await setGrownUpPin(auth, db, h(cookie), { password: "a brand new password", pin: "5082" })).toBe("wrong_password");
    expect((await parentRow("g-nopw@example.test")).grownUpPinHash).toBe(row.grownUpPinHash);
  });

  it("denied: once a PIN is set, a new Google session starts locked, and only the PIN opens the parent area", async () => {
    const { as, row } = await withPin("g-locked");
    const { location, cookie } = await continueWithGoogle(as);
    expect(location).toBe("/kids/grown-up?from=google");
    expect(await getParentActor(auth, db, h(cookie))).toBeNull();
    expect(await getKidModeState(auth, db, h(cookie))).toEqual({ state: "kid_mode", child: null });
    await expect(setGrownUpPin(auth, db, h(cookie), { password, pin: "5082" })).rejects.toMatchObject({ reason: "not_found" });
    expect(await exitKidMode(auth, db, h(cookie), "0000")).toBe("wrong_pin");
    expect(await getParentActor(auth, db, h(cookie))).toBeNull();
    expect(await exitKidMode(auth, db, h(cookie), "3917")).toBe("exited");
    expect(await getParentActor(auth, db, h(cookie))).toMatchObject({ parentUserId: row.id, familyId: row.familyId });
  });

  it("a password sign-in isn't locked: the password was just checked", async () => {
    const { as } = await withPin("g-both");
    const signIn = await auth.handler(post("/sign-in/email", { email: as.email, password }));
    expect(await getParentActor(auth, db, h(cookieHeader(signIn)))).not.toBeNull();
  });

  it("deletes the account with the PIN and the chosen password, Google's account ID included", async () => {
    const { cookie, row } = await withPin("g-delete");
    const bucket = { list: async () => ({ objects: [], truncated: false }), delete: async () => undefined } as unknown as MediaBucket;
    expect(await deleteFamilyAccount(auth, db, { bucket }, h(cookie), { password: "not the password" })).toEqual({ status: "wrong_password" });
    expect(await deleteFamilyAccount(auth, db, { bucket }, h(cookie), { password })).toMatchObject({ status: "deleted" });
    for (const rows of [
      await db.select({ id: authAccount.id }).from(authAccount).where(eq(authAccount.parentUserId, row.id)),
      await db.select({ id: authSession.id }).from(authSession).where(eq(authSession.parentUserId, row.id)),
      await db.select({ id: childProfile.id }).from(childProfile).where(eq(childProfile.familyId, row.familyId)),
    ]) {
      expect(rows).toEqual([]);
    }
  });
});

describe("settings", () => {
  const raw = {
    APP_ENV: "local",
    APP_URL: origin,
    BETTER_AUTH_SECRET: config.secret,
    TURNSTILE_SECRET_KEY: "synthetic-turnstile-secret",
  };

  it("needs both the client ID and the secret; half-set stays off, says so, and email sign-in still works", () => {
    expect(parseGoogleSignIn({ GOOGLE_CLIENT_ID: "id", GOOGLE_CLIENT_SECRET: "secret" })).toEqual({ clientId: "id", clientSecret: "secret" });
    expect(parseGoogleSignIn({})).toBeUndefined();
    const log = vi.fn();
    expect(parseParentAuthConfig({ ...raw, GOOGLE_CLIENT_ID: "synthetic-id" }, config.email, log).google).toBeUndefined();
    expect(log).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(log.mock.calls)).not.toContain("synthetic-id");
    log.mockClear();
    expect(parseParentAuthConfig(raw, config.email, log).google).toBeUndefined();
    expect(log).not.toHaveBeenCalled();
  });
});
