import { eq } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import {
  AccessDeniedError,
  createChildProfile,
  createParentAuth,
  endChildSession,
  getChildActor,
  getKidModeState,
  getParentActor,
  getSessionActors,
  InvalidInputError,
  listChildProfiles,
  listKidModeProfiles,
  maxSignInAttempts,
  signInChild,
  signInWindowMs,
  startKidMode,
  type Database,
  type OutgoingEmail,
  type ParentAuth,
  type ParentAuthConfig,
} from "../../src/access";
import { auditLog, childProfile, childSession, childSignInAttempt, parentUser } from "../../src/schema";
import { localD1 } from "./d1";
import { grant, parent, revoke } from "./seed";

// Child sign-in by PIN or picture password under a parent's session (SS-64),
// through Better Auth's real session cookies on a local D1. Covers the
// acceptance criteria: child login only on a device with an active parent
// session, rate-limited PIN attempts, and a child session that can't reach
// the parent area (no parent actor while kid mode is on). Allowed, denied and
// cross-family cases. Synthetic data only.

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
  expect((await auth.handler(new Request(link, { headers: { origin } }))).status).toBe(302);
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

/** A parent with VPC and one child (PIN 2468), signed in on one device. */
async function familyWithChild(email: string, nickname = "Kid Synth") {
  const p = await verifiedParent(email);
  await grant(db, p.familyId, ["vpc"], p.parentUserId);
  const child = await createChildProfile({ db, actor: parent(p.parentUserId, p.familyId, true) }, p.familyId, {
    nickname,
    ageBand: "5-8",
    avatar: "avatar-fox",
    pin: "2468",
    aiLevel: "off",
  });
  return { ...p, childId: child.id };
}

describe("kid mode", () => {
  it("allowed: a verified parent turns it on, which locks the parent area on that device", async () => {
    const fam = await familyWithChild("kid-on@example.test");
    expect(await getKidModeState(auth, db, h(fam.cookie))).toEqual({ state: "parent" });
    expect(await getParentActor(auth, db, h(fam.cookie))).not.toBeNull();

    expect(await startKidMode(auth, db, h(fam.cookie))).toBe(true);
    expect(await getKidModeState(auth, db, h(fam.cookie))).toEqual({ state: "kid_mode", child: null });
    // No parent actor at all, so every parent page, server action and policy check refuses.
    expect(await getParentActor(auth, db, h(fam.cookie))).toBeNull();
    expect(await getChildActor(auth, db, h(fam.cookie))).toBeNull();

    // Starting it again is harmless and can't be used to unlock.
    expect(await startKidMode(auth, db, h(fam.cookie))).toBe(true);
    expect(await getParentActor(auth, db, h(fam.cookie))).toBeNull();
  });

  it("denied: no parent session, no kid mode", async () => {
    expect(await startKidMode(auth, db, new Headers())).toBe(false);
    expect(await startKidMode(auth, db, h("storybook-local.session_token=forged.value"))).toBe(false);
    expect(await getKidModeState(auth, db, new Headers())).toEqual({ state: "signed_out" });
  });

  it("is per device: the parent's other sessions stay unlocked", async () => {
    const fam = await familyWithChild("kid-device@example.test");
    const otherDevice = await signIn("kid-device@example.test");
    await startKidMode(auth, db, h(fam.cookie));
    expect(await getParentActor(auth, db, h(fam.cookie))).toBeNull();
    expect(await getParentActor(auth, db, h(otherDevice))).toMatchObject({ familyId: fam.familyId });
  });

  it("ends only when the grown-up signs out, which removes the kid-mode row with the session", async () => {
    const fam = await familyWithChild("kid-out@example.test");
    await startKidMode(auth, db, h(fam.cookie));
    expect(await signInChild(auth, db, h(fam.cookie), fam.childId, "2468")).toBe("signed_in");
    expect((await auth.handler(post("/sign-out", {}, fam.cookie))).status).toBe(200);
    expect(await getKidModeState(auth, db, h(fam.cookie))).toEqual({ state: "signed_out" });
    expect(await getChildActor(auth, db, h(fam.cookie))).toBeNull();
    expect(await db.select().from(childSession).where(eq(childSession.familyId, fam.familyId))).toEqual([]);

    // Signing in again starts unlocked.
    const again = await signIn("kid-out@example.test");
    expect(await getParentActor(auth, db, h(again))).toMatchObject({ familyId: fam.familyId });
  });
});

// SS-236: one session check answers for the parent, the child and kid mode.
describe("getSessionActors", () => {
  const signedOut = { parent: null, child: null, kidMode: { state: "signed_out" } };

  it("allowed: the parent alone, and in kid mode the signed-in child alone", async () => {
    const fam = await familyWithChild("actors-on@example.test");
    const parentActor = { kind: "parent", parentUserId: fam.parentUserId, familyId: fam.familyId, grownUpPinVerified: false };
    expect(await getSessionActors(auth, db, h(fam.cookie))).toEqual({ parent: parentActor, child: null, kidMode: { state: "parent" } });

    await startKidMode(auth, db, h(fam.cookie));
    expect(await getSessionActors(auth, db, h(fam.cookie))).toEqual({ parent: null, child: null, kidMode: { state: "kid_mode", child: null } });

    await signInChild(auth, db, h(fam.cookie), fam.childId, "2468");
    const childActor = { kind: "child", childProfileId: fam.childId, familyId: fam.familyId, parentUserId: fam.parentUserId };
    expect(await getSessionActors(auth, db, h(fam.cookie))).toEqual({
      parent: null,
      child: childActor,
      kidMode: { state: "kid_mode", child: childActor },
    });
  });

  it("denied: nobody without a session, with a forged one, or after consent is withdrawn from a signed-in child", async () => {
    expect(await getSessionActors(auth, db, new Headers())).toEqual(signedOut);
    expect(await getSessionActors(auth, db, h("storybook-local.session_token=forged.value"))).toEqual(signedOut);

    const fam = await familyWithChild("actors-vpc@example.test");
    await startKidMode(auth, db, h(fam.cookie));
    await signInChild(auth, db, h(fam.cookie), fam.childId, "2468");
    await revoke(db, fam.familyId, "vpc", fam.parentUserId);
    expect(await getSessionActors(auth, db, h(fam.cookie))).toEqual({ parent: null, child: null, kidMode: { state: "kid_mode", child: null } });
  });

  it("cross-family: each session gives its own family's actor only", async () => {
    const famA = await familyWithChild("actors-a@example.test");
    const famB = await familyWithChild("actors-b@example.test");
    expect((await getSessionActors(auth, db, h(famA.cookie))).parent?.familyId).toBe(famA.familyId);
    expect((await getSessionActors(auth, db, h(famB.cookie))).parent?.familyId).toBe(famB.familyId);
  });
});

describe("listKidModeProfiles", () => {
  it("allowed: in kid mode, lists the session's own family's children without PIN hashes", async () => {
    const fam = await familyWithChild("pick-a@example.test", "Kid Pick");
    await startKidMode(auth, db, h(fam.cookie));
    const list = await listKidModeProfiles(auth, db, h(fam.cookie));
    expect(list).toEqual([{ id: fam.childId, nickname: "Kid Pick", avatar: "avatar-fox", ageBand: "5-8" }]);
    expect(JSON.stringify(list)).not.toContain("pbkdf2");
  });

  it("denied: empty without kid mode, without a session, and before VPC", async () => {
    const fam = await familyWithChild("pick-b@example.test");
    expect(await listKidModeProfiles(auth, db, h(fam.cookie))).toEqual([]);
    expect(await listKidModeProfiles(auth, db, new Headers())).toEqual([]);
    await startKidMode(auth, db, h(fam.cookie));
    await revoke(db, fam.familyId, "vpc", fam.parentUserId);
    expect(await listKidModeProfiles(auth, db, h(fam.cookie))).toEqual([]);
  });

  it("cross-family: never lists another family's children", async () => {
    const famA = await familyWithChild("pick-c1@example.test", "Kid Aye");
    const famB = await familyWithChild("pick-c2@example.test", "Kid Bee");
    await startKidMode(auth, db, h(famB.cookie));
    const list = await listKidModeProfiles(auth, db, h(famB.cookie));
    expect(list.map((c) => c.id)).toEqual([famB.childId]);
    expect(list.map((c) => c.id)).not.toContain(famA.childId);
  });
});

describe("signInChild", () => {
  it("allowed: the right PIN signs the child in under the parent session, with an audit row and no PIN stored", async () => {
    const fam = await familyWithChild("pin-ok@example.test");
    await startKidMode(auth, db, h(fam.cookie));
    expect(await signInChild(auth, db, h(fam.cookie), fam.childId, "2468")).toBe("signed_in");

    expect(await getChildActor(auth, db, h(fam.cookie))).toEqual({
      kind: "child",
      childProfileId: fam.childId,
      familyId: fam.familyId,
      parentUserId: fam.parentUserId,
    });
    expect(await getKidModeState(auth, db, h(fam.cookie))).toMatchObject({ state: "kid_mode", child: { childProfileId: fam.childId } });
    // Still no parent actor: a signed-in child can't reach parent settings, checkout or sharing.
    expect(await getParentActor(auth, db, h(fam.cookie))).toBeNull();

    const audit = await db.select().from(auditLog).where(eq(auditLog.action, "child_session.started"));
    expect(audit.filter((r) => r.resourceId === fam.childId)).toHaveLength(1);
    // No column holds the PIN. Compare whole values and the metadata, not a substring of the
    // whole table: random UUIDs and millisecond timestamps can contain "2468" by chance.
    const values = (rows: readonly object[]) => rows.flatMap((row) => Object.values(row).map((v) => (v instanceof Date ? v.getTime() : v)));
    const audits = await db.select().from(auditLog);
    expect(values(audits)).not.toContain("2468");
    expect(JSON.stringify(audits.map((a) => a.metadata))).not.toContain("2468");
    expect(values(await db.select().from(childSession))).not.toContain("2468");

    // The child reads only their own profile through the policy layer.
    const child = await getChildActor(auth, db, h(fam.cookie));
    await expect(listChildProfiles({ db, actor: child! }, fam.familyId)).rejects.toMatchObject({ reason: "child_not_allowed" });
  });

  it("denied: a wrong PIN, a malformed PIN, or no kid mode", async () => {
    const fam = await familyWithChild("pin-bad@example.test");
    await expect(signInChild(auth, db, h(fam.cookie), fam.childId, "2468")).rejects.toMatchObject({ reason: "not_found" });
    await startKidMode(auth, db, h(fam.cookie));
    expect(await signInChild(auth, db, h(fam.cookie), fam.childId, "1357")).toBe("wrong_pin");
    expect(await getChildActor(auth, db, h(fam.cookie))).toBeNull();
    await expect(signInChild(auth, db, h(fam.cookie), fam.childId, "24680")).rejects.toBeInstanceOf(InvalidInputError);
  });

  it("denied: child login needs an active parent session", async () => {
    const fam = await familyWithChild("pin-nosession@example.test");
    await expect(signInChild(auth, db, new Headers(), fam.childId, "2468")).rejects.toBeInstanceOf(AccessDeniedError);
    await startKidMode(auth, db, h(fam.cookie));
    expect((await auth.handler(post("/sign-out", {}, fam.cookie))).status).toBe(200);
    await expect(signInChild(auth, db, h(fam.cookie), fam.childId, "2468")).rejects.toMatchObject({ reason: "not_found" });
  });

  it("denied: no child sign-in once VPC is withdrawn", async () => {
    const fam = await familyWithChild("pin-vpc@example.test");
    await startKidMode(auth, db, h(fam.cookie));
    await revoke(db, fam.familyId, "vpc", fam.parentUserId);
    await expect(signInChild(auth, db, h(fam.cookie), fam.childId, "2468")).rejects.toMatchObject({ reason: "consent_required" });
    expect(await getChildActor(auth, db, h(fam.cookie))).toBeNull();
  });

  it("cross-family: another family's child can't be signed in, and looks like a missing one", async () => {
    const famA = await familyWithChild("pin-x1@example.test");
    const famB = await familyWithChild("pin-x2@example.test");
    await startKidMode(auth, db, h(famB.cookie));
    await expect(signInChild(auth, db, h(famB.cookie), famA.childId, "2468")).rejects.toMatchObject({ reason: "outside_family" });
    await expect(signInChild(auth, db, h(famB.cookie), "no-such-child", "2468")).rejects.toBeInstanceOf(AccessDeniedError);
    expect(await getChildActor(auth, db, h(famB.cookie))).toBeNull();
    // Nothing was counted against the other family's child.
    expect(await db.select().from(childSignInAttempt).where(eq(childSignInAttempt.childProfileId, famA.childId))).toEqual([]);
  });

  it("rate-limits attempts: after the limit even the right PIN waits, then works once the window passes", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-14T10:00:00Z"));
    const fam = await familyWithChild("pin-limit@example.test");
    await startKidMode(auth, db, h(fam.cookie));
    for (let i = 0; i < maxSignInAttempts; i += 1) {
      expect(await signInChild(auth, db, h(fam.cookie), fam.childId, "0000")).toBe("wrong_pin");
    }
    expect(await signInChild(auth, db, h(fam.cookie), fam.childId, "2468")).toBe("rate_limited");
    expect(await signInChild(auth, db, h(fam.cookie), fam.childId, "2468")).toBe("rate_limited");
    expect(await getChildActor(auth, db, h(fam.cookie))).toBeNull();
    const locked = await db.select().from(auditLog).where(eq(auditLog.action, "child_sign_in.rate_limited"));
    expect(locked.filter((r) => r.resourceId === fam.childId)).toHaveLength(1);

    // A refused attempt doesn't extend the wait.
    vi.setSystemTime(new Date(Date.parse("2026-12-14T10:00:00Z") + signInWindowMs + 1));
    expect(await signInChild(auth, db, h(fam.cookie), fam.childId, "2468")).toBe("signed_in");
    // Success clears the child's attempts.
    expect(await db.select().from(childSignInAttempt).where(eq(childSignInAttempt.childProfileId, fam.childId))).toEqual([]);
  });

  it("counts parallel guesses before checking any of them", async () => {
    const fam = await familyWithChild("pin-parallel@example.test");
    await startKidMode(auth, db, h(fam.cookie));
    const results = await Promise.all(
      Array.from({ length: maxSignInAttempts + 3 }, () => signInChild(auth, db, h(fam.cookie), fam.childId, "0000")),
    );
    expect(results.filter((r) => r === "wrong_pin").length).toBeLessThanOrEqual(maxSignInAttempts);
    expect(results).toContain("rate_limited");
  });

  it("VPC withdrawn while a child is signed in sends the device back to the picker, still locked", async () => {
    const fam = await familyWithChild("pin-withdrawn@example.test");
    await startKidMode(auth, db, h(fam.cookie));
    expect(await signInChild(auth, db, h(fam.cookie), fam.childId, "2468")).toBe("signed_in");
    await revoke(db, fam.familyId, "vpc", fam.parentUserId);
    expect(await getChildActor(auth, db, h(fam.cookie))).toBeNull();
    expect(await getKidModeState(auth, db, h(fam.cookie))).toEqual({ state: "kid_mode", child: null });
    expect(await getParentActor(auth, db, h(fam.cookie))).toBeNull();
    // Granting VPC again brings the same child back; nothing else changed.
    await grant(db, fam.familyId, ["vpc"], fam.parentUserId);
    expect(await getChildActor(auth, db, h(fam.cookie))).toMatchObject({ childProfileId: fam.childId });
  });

  it("a deleted profile sends the device back to the picker, still locked", async () => {
    const fam = await familyWithChild("pin-deleted@example.test");
    await startKidMode(auth, db, h(fam.cookie));
    await signInChild(auth, db, h(fam.cookie), fam.childId, "2468");
    await db.delete(childProfile).where(eq(childProfile.id, fam.childId));
    expect(await getKidModeState(auth, db, h(fam.cookie))).toEqual({ state: "kid_mode", child: null });
    expect(await getParentActor(auth, db, h(fam.cookie))).toBeNull();
  });
});

describe("endChildSession", () => {
  it("allowed: signs the child out to the picker and keeps the device locked", async () => {
    const fam = await familyWithChild("end-a@example.test");
    await startKidMode(auth, db, h(fam.cookie));
    await signInChild(auth, db, h(fam.cookie), fam.childId, "2468");
    expect(await endChildSession(auth, db, h(fam.cookie))).toBe(true);
    expect(await getKidModeState(auth, db, h(fam.cookie))).toEqual({ state: "kid_mode", child: null });
    expect(await getParentActor(auth, db, h(fam.cookie))).toBeNull();
  });

  it("denied: nothing to end without a session or a signed-in child", async () => {
    const fam = await familyWithChild("end-b@example.test");
    expect(await endChildSession(auth, db, new Headers())).toBe(false);
    expect(await endChildSession(auth, db, h(fam.cookie))).toBe(false);
  });

  it("cross-family: ending one device's child leaves another family's session alone", async () => {
    const famA = await familyWithChild("end-x1@example.test");
    const famB = await familyWithChild("end-x2@example.test");
    for (const fam of [famA, famB]) {
      await startKidMode(auth, db, h(fam.cookie));
      await signInChild(auth, db, h(fam.cookie), fam.childId, "2468");
    }
    await endChildSession(auth, db, h(famB.cookie));
    expect(await getChildActor(auth, db, h(famA.cookie))).toMatchObject({ childProfileId: famA.childId });
    expect(await getChildActor(auth, db, h(famB.cookie))).toBeNull();
  });
});

describe("retention", () => {
  it("prunes every child's sign-in attempts once they leave the rate-limit window", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const start = Date.parse("2026-12-15T09:00:00Z");
    vi.setSystemTime(new Date(start));
    const famA = await familyWithChild("keep-a@example.test");
    const famB = await familyWithChild("keep-b@example.test");
    await startKidMode(auth, db, h(famA.cookie));
    await startKidMode(auth, db, h(famB.cookie));
    expect(await signInChild(auth, db, h(famA.cookie), famA.childId, "0000")).toBe("wrong_pin");
    vi.setSystemTime(new Date(start + signInWindowMs + 1));
    expect(await signInChild(auth, db, h(famB.cookie), famB.childId, "0000")).toBe("wrong_pin");
    expect(await db.select().from(childSignInAttempt).where(eq(childSignInAttempt.childProfileId, famA.childId))).toEqual([]);
  });
});
