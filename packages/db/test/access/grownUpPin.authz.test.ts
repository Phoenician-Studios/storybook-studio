import { and, eq } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import {
  AccessDeniedError,
  createChildProfile,
  createParentAuth,
  exitKidMode,
  getChildActor,
  getGrownUpPinStatus,
  getKidModeState,
  getParentActor,
  grownUpUnlockTtlMs,
  grownUpWindowMs,
  InvalidInputError,
  isWeakGrownUpPin,
  lockGrownUpGate,
  maxGrownUpAttempts,
  revokeParentalConsent,
  setChildAiLevel,
  setGrownUpPin,
  signInChild,
  spendGrownUpUnlock,
  startKidMode,
  unlockGrownUpGate,
  type Database,
  type OutgoingEmail,
  type ParentAuth,
  type ParentAuthConfig,
} from "../../src/access";
import { auditLog, childProfile, grownUpAttempt, grownUpUnlock, parentUser } from "../../src/schema";
import { localD1 } from "./d1";
import { child, grant, parent } from "./seed";

// The grown-up PIN (SS-65) through Better Auth's real session cookies on a
// local D1: setting and changing it with the account password, the approval
// gate it opens on one session, the rate limit and lockout, leaving kid mode
// with it, and the gated actions it unlocks (consent, AI level). Allowed,
// denied and cross-family cases. Synthetic data only.

const origin = "http://localhost:3000";
const passToken = "turnstile-pass";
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
};

const realFetch = globalThis.fetch;

beforeAll(async () => {
  ({ db, dispose } = await localD1());
  auth = createParentAuth(db, config);
});

afterAll(async () => {
  await dispose();
});

beforeEach(() => {
  vi.stubGlobal("fetch", async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (url.startsWith("https://challenges.cloudflare.com/turnstile/v0/siteverify")) {
      return Response.json({ success: true, hostname: "app.example.test", "error-codes": [] });
    }
    return realFetch(input, init);
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

let ip = 0;
function post(path: string, body: unknown, cookie?: string): Request {
  const headers = new Headers({ "content-type": "application/json", origin, "x-captcha-response": passToken });
  headers.set("x-forwarded-for", `198.51.100.${(ip++ % 250) + 1}`);
  if (cookie) headers.set("cookie", cookie);
  return new Request(`${origin}/api/auth${path}`, { method: "POST", headers, body: JSON.stringify(body) });
}

function cookieHeader(response: Response): string {
  return response.headers
    .getSetCookie()
    .map((c) => c.split(";")[0])
    .join("; ");
}

const password = "correct horse battery";

/** Sign up, verify and sign in a parent; returns the session cookie and the parent's family. */
async function verifiedParent(email: string): Promise<{ cookie: string; parentUserId: string; familyId: string }> {
  expect((await auth.handler(post("/sign-up/email", { name: "Synthetic Parent", email, password }))).status).toBe(200);
  const message = [...outbox].reverse().find((m) => m.to === email);
  const link = message?.text.match(/https?:\/\/\S+/)?.[0];
  if (!link) throw new Error("No verification link");
  expect((await auth.handler(new Request(link, { headers: { origin, "x-forwarded-for": `198.51.100.${(ip++ % 250) + 1}` } }))).status).toBe(302);
  const cookie = await signIn(email);
  const [row] = await db.select().from(parentUser).where(eq(parentUser.email, email));
  if (!row) throw new Error("No parent row");
  return { cookie, parentUserId: row.id, familyId: row.familyId };
}

async function signIn(email: string): Promise<string> {
  const response = await auth.handler(post("/sign-in/email", { email, password }));
  expect(response.status).toBe(200);
  return cookieHeader(response);
}

const h = (cookie: string) => new Headers({ cookie });

async function expectDenied(run: () => Promise<unknown>, reason: string) {
  const error = await run().then(
    () => null,
    (e: unknown) => e,
  );
  expect(error).toBeInstanceOf(AccessDeniedError);
  expect((error as AccessDeniedError).reason).toBe(reason);
}

const grownUpPin = "3917";

/** A family with VPC and one child (PIN 2468), and a parent signed in on one device. */
async function family(email: string) {
  const p = await verifiedParent(email);
  await grant(db, p.familyId, ["vpc"], p.parentUserId);
  const kid = await createChildProfile({ db, actor: parent(p.parentUserId, p.familyId, true) }, p.familyId, {
    nickname: "Kid Synth",
    ageBand: "5-8",
    avatar: "avatar-fox",
    pin: "2468",
    aiLevel: "off",
  });
  return { ...p, childId: kid.id };
}

/** The same family with its grown-up PIN set (which opens the gate on that session). */
async function familyWithPin(email: string) {
  const fam = await family(email);
  expect(await setGrownUpPin(auth, db, h(fam.cookie), { password, pin: grownUpPin })).toBe("saved");
  return fam;
}

const actorOf = async (cookie: string) => getParentActor(auth, db, h(cookie));

describe("isWeakGrownUpPin", () => {
  it("refuses repeated digits and runs, accepts the rest", () => {
    for (const pin of ["0000", "1111", "1234", "6789", "9876", "3210"]) expect(isWeakGrownUpPin(pin), pin).toBe(true);
    for (const pin of ["3917", "2468", "1235", "0912"]) expect(isWeakGrownUpPin(pin), pin).toBe(false);
  });
});

describe("setGrownUpPin", () => {
  it("allowed: with the account password, stores only a hash, opens the gate here and audits it", async () => {
    const fam = await family("pin-set@example.test");
    expect((await actorOf(fam.cookie))?.grownUpPinVerified).toBe(false);
    expect(await getGrownUpPinStatus({ db, actor: parent(fam.parentUserId, fam.familyId) }, fam.familyId)).toEqual({ isSet: false, unlocked: false, needsPassword: false });

    expect(await setGrownUpPin(auth, db, h(fam.cookie), { password, pin: grownUpPin })).toBe("saved");
    const [row] = await db.select({ hash: parentUser.grownUpPinHash }).from(parentUser).where(eq(parentUser.id, fam.parentUserId));
    expect(row?.hash).toMatch(/^pbkdf2-sha256\$/);
    expect(row?.hash).not.toBe(grownUpPin);

    const actor = await actorOf(fam.cookie);
    expect(actor?.grownUpPinVerified).toBe(true);
    expect(await getGrownUpPinStatus({ db, actor: actor! }, fam.familyId)).toEqual({ isSet: true, unlocked: true, needsPassword: false });

    const audits = await db.select().from(auditLog).where(and(eq(auditLog.familyId, fam.familyId), eq(auditLog.action, "grown_up_pin.set")));
    expect(audits).toHaveLength(1);
    // Whole values and the metadata, not a substring of the rows: IDs and timestamps can contain any 4 digits.
    expect(audits.flatMap((a) => Object.values(a))).not.toContain(grownUpPin);
    expect(audits.map((a) => a.metadata)).toEqual([null]);
    expect(JSON.stringify(audits)).not.toContain(password);
  });

  it("changing it needs the password, not the old PIN, and closes the gate on the parent's other sessions", async () => {
    const fam = await familyWithPin("pin-change@example.test");
    const other = await signIn("pin-change@example.test");
    expect(await unlockGrownUpGate(auth, db, h(other), grownUpPin)).toBe("unlocked");
    expect((await actorOf(other))?.grownUpPinVerified).toBe(true);

    expect(await setGrownUpPin(auth, db, h(fam.cookie), { password, pin: "5082" })).toBe("saved");
    expect((await actorOf(other))?.grownUpPinVerified).toBe(false);
    expect((await actorOf(fam.cookie))?.grownUpPinVerified).toBe(true);
    expect(await unlockGrownUpGate(auth, db, h(other), grownUpPin)).toBe("wrong_pin");
    expect(await unlockGrownUpGate(auth, db, h(other), "5082")).toBe("unlocked");
    const changed = await db.select().from(auditLog).where(and(eq(auditLog.familyId, fam.familyId), eq(auditLog.action, "grown_up_pin.changed")));
    expect(changed).toHaveLength(1);
  });

  it("denied: a wrong password changes nothing", async () => {
    const fam = await familyWithPin("pin-wrong-pw@example.test");
    expect(await setGrownUpPin(auth, db, h(fam.cookie), { password: "not the password", pin: "5082" })).toBe("wrong_password");
    expect(await unlockGrownUpGate(auth, db, h(fam.cookie), grownUpPin)).toBe("unlocked");
  });

  it("refuses a weak PIN, a malformed one, and one that matches a child's PIN", async () => {
    const fam = await family("pin-rules@example.test");
    expect(await setGrownUpPin(auth, db, h(fam.cookie), { password, pin: "1234" })).toBe("weak_pin");
    await expect(setGrownUpPin(auth, db, h(fam.cookie), { password, pin: "12a4" })).rejects.toBeInstanceOf(InvalidInputError);
    expect(await setGrownUpPin(auth, db, h(fam.cookie), { password, pin: "2468" })).toBe("matches_child_pin");
    const [row] = await db.select({ hash: parentUser.grownUpPinHash }).from(parentUser).where(eq(parentUser.id, fam.parentUserId));
    expect(row?.hash).toBeNull();
  });

  it("rate-limits password attempts: after the limit even the right password waits", async () => {
    const fam = await family("pin-pw-limit@example.test");
    for (let i = 0; i < maxGrownUpAttempts; i += 1) {
      expect(await setGrownUpPin(auth, db, h(fam.cookie), { password: `wrong-${i}`, pin: grownUpPin })).toBe("wrong_password");
    }
    expect(await setGrownUpPin(auth, db, h(fam.cookie), { password, pin: grownUpPin })).toBe("rate_limited");
    const locked = await db.select().from(auditLog).where(and(eq(auditLog.familyId, fam.familyId), eq(auditLog.action, "grown_up_pin.locked_out")));
    expect(locked).toHaveLength(1);
  });

  it("denied: no session, or a device in kid mode, can't set it", async () => {
    await expectDenied(() => setGrownUpPin(auth, db, new Headers(), { password, pin: grownUpPin }), "not_found");
    const fam = await family("pin-kid-mode@example.test");
    await startKidMode(auth, db, h(fam.cookie));
    await expectDenied(() => setGrownUpPin(auth, db, h(fam.cookie), { password, pin: grownUpPin }), "not_found");
  });

  it("cross-family: setting a PIN touches only the session's own parent", async () => {
    const famA = await familyWithPin("pin-cross-a@example.test");
    const famB = await family("pin-cross-b@example.test");
    expect(await setGrownUpPin(auth, db, h(famB.cookie), { password, pin: "5082" })).toBe("saved");
    expect(await unlockGrownUpGate(auth, db, h(famA.cookie), grownUpPin)).toBe("unlocked");
    expect(await unlockGrownUpGate(auth, db, h(famA.cookie), "5082")).toBe("wrong_pin");
    await expectDenied(() => getGrownUpPinStatus({ db, actor: parent(famB.parentUserId, famB.familyId) }, famA.familyId), "outside_family");
    await expectDenied(() => getGrownUpPinStatus({ db, actor: child(famA.childId, famA.familyId, famA.parentUserId) }, famA.familyId), "child_not_allowed");
  });
});

describe("spendGrownUpUnlock (SS-103)", () => {
  it("allowed: one PIN entry is good for one action, even when several ask at once, on this session only", async () => {
    const fam = await familyWithPin("gate-spend@example.test");
    const other = await signIn("gate-spend@example.test");
    await unlockGrownUpGate(auth, db, h(other), grownUpPin);
    await unlockGrownUpGate(auth, db, h(fam.cookie), grownUpPin);
    const spent = await Promise.all([1, 2, 3].map(() => spendGrownUpUnlock(auth, db, h(fam.cookie))));
    expect(spent.filter(Boolean)).toHaveLength(1);
    expect((await actorOf(fam.cookie))?.grownUpPinVerified).toBe(false);
    expect((await actorOf(other))?.grownUpPinVerified).toBe(true);
  });

  it("denied: no session, a gate that isn't open, an expired one, and another family's session leaves this one alone", async () => {
    const fam = await familyWithPin("gate-spend-a@example.test");
    const stranger = await familyWithPin("gate-spend-b@example.test");
    await unlockGrownUpGate(auth, db, h(fam.cookie), grownUpPin);
    await lockGrownUpGate(auth, db, h(stranger.cookie));
    expect(await spendGrownUpUnlock(auth, db, new Headers())).toBe(false);
    expect(await spendGrownUpUnlock(auth, db, h(stranger.cookie))).toBe(false);
    expect((await actorOf(fam.cookie))?.grownUpPinVerified).toBe(true);
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date(Date.now() + grownUpUnlockTtlMs + 1000));
    expect(await spendGrownUpUnlock(auth, db, h(fam.cookie))).toBe(false);
    vi.useRealTimers();
  });
});

describe("unlockGrownUpGate and lockGrownUpGate", () => {
  it("allowed: the right PIN opens the gate on this session only, until it expires or is locked", async () => {
    const fam = await familyWithPin("gate-open@example.test");
    expect(await lockGrownUpGate(auth, db, h(fam.cookie))).toBe(true);
    expect((await actorOf(fam.cookie))?.grownUpPinVerified).toBe(false);

    const other = await signIn("gate-open@example.test");
    expect(await unlockGrownUpGate(auth, db, h(fam.cookie), grownUpPin)).toBe("unlocked");
    expect((await actorOf(fam.cookie))?.grownUpPinVerified).toBe(true);
    expect((await actorOf(other))?.grownUpPinVerified).toBe(false);

    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date(Date.now() + grownUpUnlockTtlMs + 1000));
    expect((await actorOf(fam.cookie))?.grownUpPinVerified).toBe(false);
    vi.useRealTimers();

    expect(await unlockGrownUpGate(auth, db, h(fam.cookie), grownUpPin)).toBe("unlocked");
    expect(await lockGrownUpGate(auth, db, h(fam.cookie))).toBe(true);
    expect((await actorOf(fam.cookie))?.grownUpPinVerified).toBe(false);
  });

  it("existing parents without a PIN get no_pin, and the gate stays shut", async () => {
    const fam = await family("gate-no-pin@example.test");
    expect(await unlockGrownUpGate(auth, db, h(fam.cookie), grownUpPin)).toBe("no_pin");
    expect((await actorOf(fam.cookie))?.grownUpPinVerified).toBe(false);
  });

  it("denied: a child's PIN, or a wrong one, doesn't open it", async () => {
    const fam = await familyWithPin("gate-wrong@example.test");
    await lockGrownUpGate(auth, db, h(fam.cookie));
    expect(await unlockGrownUpGate(auth, db, h(fam.cookie), "2468")).toBe("wrong_pin");
    expect((await actorOf(fam.cookie))?.grownUpPinVerified).toBe(false);
    await expect(unlockGrownUpGate(auth, db, h(fam.cookie), "39")).rejects.toBeInstanceOf(InvalidInputError);
    await expectDenied(() => unlockGrownUpGate(auth, db, new Headers(), grownUpPin), "not_found");
  });

  it("locks out after the limit, even for the right PIN, until the window passes; a new PIN set with the password ends it", async () => {
    const fam = await familyWithPin("gate-lockout@example.test");
    await lockGrownUpGate(auth, db, h(fam.cookie));
    const start = Date.now();
    for (let i = 1; i < maxGrownUpAttempts; i += 1) expect(await unlockGrownUpGate(auth, db, h(fam.cookie), "0912")).toBe("wrong_pin");
    expect(await unlockGrownUpGate(auth, db, h(fam.cookie), "0912")).toBe("locked");
    expect(await unlockGrownUpGate(auth, db, h(fam.cookie), grownUpPin)).toBe("locked");
    expect((await actorOf(fam.cookie))?.grownUpPinVerified).toBe(false);
    const audits = await db.select().from(auditLog).where(and(eq(auditLog.familyId, fam.familyId), eq(auditLog.action, "grown_up_pin.locked_out")));
    expect(audits).toHaveLength(1);
    expect(audits.map((a) => a.metadata)).toEqual([{ kind: "pin", attempts: maxGrownUpAttempts }]);

    // The lockout spans the parent's devices.
    const other = await signIn("gate-lockout@example.test");
    expect(await unlockGrownUpGate(auth, db, h(other), grownUpPin)).toBe("locked");

    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date(start + grownUpWindowMs + 1000));
    expect(await unlockGrownUpGate(auth, db, h(fam.cookie), grownUpPin)).toBe("unlocked");
    vi.useRealTimers();

    // A right PIN clears the attempts; setting a new PIN with the password does too.
    expect(await db.select().from(grownUpAttempt).where(and(eq(grownUpAttempt.parentUserId, fam.parentUserId), eq(grownUpAttempt.kind, "pin")))).toEqual([]);
  });

  it("setting a new PIN with the password ends a lockout", async () => {
    const fam = await familyWithPin("gate-reset@example.test");
    for (let i = 0; i < maxGrownUpAttempts; i += 1) await unlockGrownUpGate(auth, db, h(fam.cookie), "0912");
    expect(await unlockGrownUpGate(auth, db, h(fam.cookie), grownUpPin)).toBe("locked");
    expect(await setGrownUpPin(auth, db, h(fam.cookie), { password, pin: "5082" })).toBe("saved");
    expect(await unlockGrownUpGate(auth, db, h(fam.cookie), "5082")).toBe("unlocked");
  });

  it("cross-family: one parent's attempts never lock out another", async () => {
    const famA = await familyWithPin("gate-cross-a@example.test");
    const famB = await familyWithPin("gate-cross-b@example.test");
    for (let i = 0; i < maxGrownUpAttempts; i += 1) await unlockGrownUpGate(auth, db, h(famA.cookie), "0912");
    expect(await unlockGrownUpGate(auth, db, h(famB.cookie), grownUpPin)).toBe("unlocked");
  });

  it("starting kid mode closes the gate, and kid mode has no parent actor at all", async () => {
    const fam = await familyWithPin("gate-kid@example.test");
    expect((await actorOf(fam.cookie))?.grownUpPinVerified).toBe(true);
    await startKidMode(auth, db, h(fam.cookie));
    expect(await actorOf(fam.cookie)).toBeNull();
    await expectDenied(() => unlockGrownUpGate(auth, db, h(fam.cookie), grownUpPin), "not_found");
    expect(await db.select().from(grownUpUnlock).where(eq(grownUpUnlock.parentUserId, fam.parentUserId))).toEqual([]);
  });
});

describe("exitKidMode", () => {
  it("allowed: the grown-up PIN ends kid mode, signs the child out and opens the gate", async () => {
    const fam = await familyWithPin("exit-ok@example.test");
    await startKidMode(auth, db, h(fam.cookie));
    expect(await signInChild(auth, db, h(fam.cookie), fam.childId, "2468")).toBe("signed_in");

    expect(await exitKidMode(auth, db, h(fam.cookie), grownUpPin)).toBe("exited");
    expect(await getKidModeState(auth, db, h(fam.cookie))).toEqual({ state: "parent" });
    expect(await getChildActor(auth, db, h(fam.cookie))).toBeNull();
    expect((await actorOf(fam.cookie))?.grownUpPinVerified).toBe(true);
    const ended = await db.select().from(auditLog).where(and(eq(auditLog.familyId, fam.familyId), eq(auditLog.action, "kid_mode.ended")));
    expect(ended).toHaveLength(1);
  });

  it("denied: a child's PIN or a wrong PIN leaves kid mode on; no PIN set means signing out instead", async () => {
    const fam = await familyWithPin("exit-wrong@example.test");
    await startKidMode(auth, db, h(fam.cookie));
    expect(await exitKidMode(auth, db, h(fam.cookie), "2468")).toBe("wrong_pin");
    expect(await getKidModeState(auth, db, h(fam.cookie))).toEqual({ state: "kid_mode", child: null });

    const noPin = await family("exit-no-pin@example.test");
    await startKidMode(auth, db, h(noPin.cookie));
    expect(await exitKidMode(auth, db, h(noPin.cookie), grownUpPin)).toBe("no_pin");
    expect(await actorOf(noPin.cookie)).toBeNull();
  });

  it("denied: only a session in kid mode", async () => {
    const fam = await familyWithPin("exit-not-kid@example.test");
    await expectDenied(() => exitKidMode(auth, db, h(fam.cookie), grownUpPin), "not_found");
    await expectDenied(() => exitKidMode(auth, db, new Headers(), grownUpPin), "not_found");
  });

  it("rate-limited with the same lockout as the gate", async () => {
    const fam = await familyWithPin("exit-lockout@example.test");
    await startKidMode(auth, db, h(fam.cookie));
    for (let i = 1; i < maxGrownUpAttempts; i += 1) expect(await exitKidMode(auth, db, h(fam.cookie), "0912")).toBe("wrong_pin");
    expect(await exitKidMode(auth, db, h(fam.cookie), "0912")).toBe("locked");
    expect(await exitKidMode(auth, db, h(fam.cookie), grownUpPin)).toBe("locked");
    expect(await actorOf(fam.cookie)).toBeNull();
  });

  it("cross-family: another family's grown-up PIN doesn't end kid mode here", async () => {
    const famA = await familyWithPin("exit-cross-a@example.test");
    const famB = await family("exit-cross-b@example.test");
    expect(await setGrownUpPin(auth, db, h(famB.cookie), { password, pin: "5082" })).toBe("saved");
    await startKidMode(auth, db, h(famA.cookie));
    expect(await exitKidMode(auth, db, h(famA.cookie), "5082")).toBe("wrong_pin");
    expect(await actorOf(famA.cookie)).toBeNull();
  });
});

describe("child PINs stay distinct from the grown-up PIN", () => {
  it("refuses a new child whose PIN is the grown-up PIN", async () => {
    const fam = await familyWithPin("distinct@example.test");
    const actor = (await actorOf(fam.cookie))!;
    await expect(
      createChildProfile({ db, actor }, fam.familyId, { nickname: "Kid Two", ageBand: "9-12", avatar: "avatar-owl", pin: grownUpPin, aiLevel: "off" }),
    ).rejects.toEqual(new InvalidInputError("pinMatchesGrownUpPin"));
    const kids = await db.select().from(childProfile).where(eq(childProfile.familyId, fam.familyId));
    expect(kids).toHaveLength(1);
  });

  it("denied: with the gate shut, adding a child needs the PIN first, so the check can't be used to guess it", async () => {
    const fam = await familyWithPin("distinct-shut@example.test");
    await lockGrownUpGate(auth, db, h(fam.cookie));
    const shut = (await actorOf(fam.cookie))!;
    for (const pin of [grownUpPin, "5082"]) {
      await expectDenied(
        () => createChildProfile({ db, actor: shut }, fam.familyId, { nickname: "Kid Guess", ageBand: "5-8", avatar: "avatar-cat", pin, aiLevel: "off" }),
        "grown_up_pin_required",
      );
    }
    const kids = await db.select().from(childProfile).where(eq(childProfile.familyId, fam.familyId));
    expect(kids).toHaveLength(1);
  });
});

describe("gated actions with a real session (SS-65)", () => {
  it("allowed: with the gate open the parent changes a child's AI level and consent; denied once it is locked", async () => {
    const fam = await familyWithPin("gated@example.test");
    const open = (await actorOf(fam.cookie))!;
    expect((await setChildAiLevel({ db, actor: open }, fam.childId, "light")).aiLevel).toBe("light");
    const audits = await db.select().from(auditLog).where(and(eq(auditLog.familyId, fam.familyId), eq(auditLog.action, "child_profile.ai_level_changed")));
    expect(audits.map((a) => a.metadata)).toEqual([{ aiLevel: "light", previous: "off" }]);

    await lockGrownUpGate(auth, db, h(fam.cookie));
    const shut = (await actorOf(fam.cookie))!;
    await expectDenied(() => setChildAiLevel({ db, actor: shut }, fam.childId, "full"), "grown_up_pin_required");
    await expectDenied(() => revokeParentalConsent({ db, actor: shut }, fam.familyId), "grown_up_pin_required");
    const [row] = await db.select({ aiLevel: childProfile.aiLevel }).from(childProfile).where(eq(childProfile.id, fam.childId));
    expect(row?.aiLevel).toBe("light");

    expect(await unlockGrownUpGate(auth, db, h(fam.cookie), grownUpPin)).toBe("unlocked");
    expect((await revokeParentalConsent({ db, actor: (await actorOf(fam.cookie))! }, fam.familyId)).vpc).toBeNull();
  });

  it("setChildAiLevel: denied for a child, refuses bad levels, and cross-family looks like a missing profile", async () => {
    const famA = await familyWithPin("ai-a@example.test");
    const famB = await familyWithPin("ai-b@example.test");
    const actorA = (await actorOf(famA.cookie))!;
    const actorB = (await actorOf(famB.cookie))!;
    await expectDenied(() => setChildAiLevel({ db, actor: child(famA.childId, famA.familyId, famA.parentUserId) }, famA.childId, "full"), "child_not_allowed");
    await expect(setChildAiLevel({ db, actor: actorA }, famA.childId, "max" as never)).rejects.toBeInstanceOf(InvalidInputError);
    await expectDenied(() => setChildAiLevel({ db, actor: actorB }, famA.childId, "full"), "outside_family");
    await expectDenied(() => setChildAiLevel({ db, actor: actorA }, "no-such-child", "full"), "not_found");
    const [row] = await db.select({ aiLevel: childProfile.aiLevel }).from(childProfile).where(eq(childProfile.id, famA.childId));
    expect(row?.aiLevel).toBe("off");
  });
});
