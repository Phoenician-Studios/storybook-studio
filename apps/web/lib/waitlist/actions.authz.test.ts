import { beforeEach, describe, expect, it, vi } from "vitest";

// Authorization test for the waitlist server actions (SS-45). They are
// public: a visitor has no session and no actor. So "allowed" is a complete
// form with a passed security check on an open waitlist; "denied" is anything
// else (closed, a failed or missing check, a missing adult box, extra
// fields); and "cross-family" is that nothing in the request can name another
// person's row: joining takes an address and nothing else, leaving takes the
// link's token and nothing else, and the answer never says whether an address
// was already on the list. Synthetic data only.

const openWaitlist = vi.fn();
const waitlistDatabase = vi.fn();
const verifyTurnstile = vi.fn();
const joinWaitlist = vi.fn();
const leaveWaitlist = vi.fn();
const log = vi.fn();
const recordMarketing = vi.fn();
vi.mock("@/lib/marketing/metrics", () => ({ recordMarketing: (...args: unknown[]) => recordMarketing(...args) }));
vi.mock("./server", () => ({ openWaitlist: () => openWaitlist(), waitlistDatabase: () => waitlistDatabase() }));
vi.mock("@/lib/security/turnstile", () => ({ verifyTurnstile: (...args: unknown[]) => verifyTurnstile(...args) }));
vi.mock("@/lib/log", () => ({ serverLog: { log: (...args: unknown[]) => log(...args) }, errorName: (e: unknown) => (e instanceof Error ? e.name : "unknown") }));
vi.mock("@storybook-studio/db/access", async (original) => ({
  ...(await original<typeof import("@storybook-studio/db/access")>()),
  joinWaitlist: (...args: unknown[]) => joinWaitlist(...args),
  leaveWaitlist: (...args: unknown[]) => leaveWaitlist(...args),
}));

class Redirected extends Error {
  constructor(readonly to: string) {
    super(`redirect ${to}`);
  }
}
vi.mock("next/navigation", () => ({
  redirect: (to: string) => {
    throw new Redirected(to);
  },
}));

const { InvalidInputError, WaitlistBusyError } = await import("@storybook-studio/db/access");
const { joinWaitlistAction, leaveWaitlistAction } = await import("./actions");

const db = { synthetic: true };
const email = { send: vi.fn() };
const config = { appEnv: "staging", baseURL: "https://app.example.test", turnstileSecretKey: "synthetic-turnstile-secret", turnstileAllowedHostnames: ["app.example.test"], email };
const valid = { email: "grown-up@example.test", adultAttested: true, turnstileToken: "synthetic-token" };

beforeEach(() => {
  for (const mock of [openWaitlist, waitlistDatabase, verifyTurnstile, joinWaitlist, leaveWaitlist, log, recordMarketing]) mock.mockReset();
  openWaitlist.mockResolvedValue({ config, db, siteKey: "synthetic-site-key" });
  waitlistDatabase.mockResolvedValue(db);
  verifyTurnstile.mockResolvedValue("verified");
  joinWaitlist.mockResolvedValue("confirmation_sent");
});

describe("joinWaitlistAction", () => {
  it("allowed: checks Turnstile on the server for this form, then joins with the address, the box and the configured origin only", async () => {
    expect(await joinWaitlistAction(valid)).toEqual({ status: "sent" });
    expect(verifyTurnstile).toHaveBeenCalledWith({ secretKey: "synthetic-turnstile-secret", token: "synthetic-token", allowedHostnames: ["app.example.test"], action: "waitlist" });
    expect(joinWaitlist).toHaveBeenCalledWith(db, email, { email: "grown-up@example.test", adultAttested: true, baseURL: "https://app.example.test" });
  });

  it("answers the same for a new address, one already on the list and one past its email limit", async () => {
    for (const outcome of ["confirmation_sent", "already_joined_sent", "email_limit_reached"]) {
      joinWaitlist.mockResolvedValue(outcome);
      expect(await joinWaitlistAction(valid)).toEqual({ status: "sent" });
    }
  });

  it("counts a new confirmation email only (SS-48): no address or ID in the count, whatever the visitor is told", async () => {
    expect(await joinWaitlistAction(valid)).toEqual({ status: "sent" });
    expect(recordMarketing).toHaveBeenCalledTimes(1);
    expect(recordMarketing).toHaveBeenCalledWith({ name: "waitlist.joined", variant: "none" });
    for (const outcome of ["already_joined_sent", "email_limit_reached"]) {
      joinWaitlist.mockResolvedValue(outcome);
      expect(await joinWaitlistAction(valid)).toEqual({ status: "sent" });
    }
    expect(recordMarketing).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(recordMarketing.mock.calls)).not.toContain("example.test");
  });

  it("counts nothing when the form is refused: closed, a failed check, a bad form or a data-layer refusal", async () => {
    openWaitlist.mockResolvedValueOnce(null);
    await joinWaitlistAction(valid);
    verifyTurnstile.mockResolvedValueOnce("rejected");
    await joinWaitlistAction(valid);
    await joinWaitlistAction({ ...valid, adultAttested: false });
    joinWaitlist.mockRejectedValueOnce(new WaitlistBusyError());
    await joinWaitlistAction(valid);
    expect(recordMarketing).not.toHaveBeenCalled();
  });

  it("denied: a closed waitlist refuses before anything else", async () => {
    openWaitlist.mockResolvedValue(null);
    expect(await joinWaitlistAction(valid)).toEqual({ status: "closed" });
    expect(verifyTurnstile).not.toHaveBeenCalled();
    expect(joinWaitlist).not.toHaveBeenCalled();
  });

  it("denied: a failed, missing or unreachable security check stores nothing", async () => {
    for (const result of ["rejected", "unavailable"]) {
      verifyTurnstile.mockResolvedValue(result);
      expect(await joinWaitlistAction(valid)).toEqual({ status: "security_check" });
    }
    expect(joinWaitlist).not.toHaveBeenCalled();
    expect(log).toHaveBeenCalledWith("error", "waitlist.turnstile_unavailable", { alert: true });
  });

  it("denied: no adult box or a bad address, before Turnstile is even asked", async () => {
    expect(await joinWaitlistAction({ ...valid, adultAttested: false })).toEqual({ status: "invalid", fields: ["adultAttested"] });
    expect(await joinWaitlistAction({ ...valid, email: "parent@example" })).toEqual({ status: "invalid", fields: ["email"] });
    expect(await joinWaitlistAction({ ...valid, email: "", adultAttested: false })).toEqual({ status: "invalid", fields: ["email", "adultAttested"] });
    expect(verifyTurnstile).not.toHaveBeenCalled();
    expect(joinWaitlist).not.toHaveBeenCalled();
  });

  it("denied: anything else in the request (a child's name or age, a family ID, a base URL) refuses the whole form", async () => {
    for (const extra of [{ childName: "Kid Synthetic" }, { childAge: 7 }, { familyId: "fam-b" }, { baseURL: "https://evil.example.test" }, { name: "A Grown-up" }]) {
      expect((await joinWaitlistAction({ ...valid, ...extra })).status).toBe("invalid");
    }
    for (const bad of [null, undefined, "grown-up@example.test", [], { email: valid.email }, { ...valid, adultAttested: "true" }]) {
      expect((await joinWaitlistAction(bad)).status).toBe("invalid");
    }
    expect(joinWaitlist).not.toHaveBeenCalled();
  });

  it("maps the data layer's refusals to safe answers, and logs outcomes only: never the address or the token", async () => {
    joinWaitlist.mockRejectedValueOnce(new InvalidInputError("email"));
    expect(await joinWaitlistAction(valid)).toEqual({ status: "invalid", fields: ["email"] });
    joinWaitlist.mockRejectedValueOnce(new WaitlistBusyError());
    expect(await joinWaitlistAction(valid)).toEqual({ status: "try_later" });
    joinWaitlist.mockRejectedValueOnce(new Error("synthetic send failure for grown-up@example.test"));
    expect(await joinWaitlistAction(valid)).toEqual({ status: "try_later" });
    await joinWaitlistAction(valid);
    const logged = JSON.stringify(log.mock.calls);
    expect(logged).toContain("waitlist.join");
    expect(logged).not.toContain("example.test");
    expect(logged).not.toContain("synthetic-token");
    expect(logged).not.toContain("synthetic-turnstile-secret");
  });
});

describe("leaveWaitlistAction", () => {
  function form(fields: Record<string, string>): FormData {
    const data = new FormData();
    for (const [key, value] of Object.entries(fields)) data.set(key, value);
    return data;
  }

  it("allowed: the link's token deletes its own address, and only the token is passed on", async () => {
    leaveWaitlist.mockResolvedValue("left");
    await expect(leaveWaitlistAction(form({ token: "synthetic-leave-token", email: "someone-else@example.test", id: "another-row" }))).rejects.toEqual(
      new Redirected("/waitlist/leave?done=1"),
    );
    expect(leaveWaitlist).toHaveBeenCalledWith(db, "synthetic-leave-token");
  });

  it("denied: a used, replaced or made-up link never says “you’ve left”", async () => {
    leaveWaitlist.mockResolvedValue("invalid");
    await expect(leaveWaitlistAction(form({ token: "made-up" }))).rejects.toEqual(new Redirected("/waitlist/leave?invalid=1"));
    await expect(leaveWaitlistAction(form({}))).rejects.toEqual(new Redirected("/waitlist/leave?invalid=1"));
    expect(leaveWaitlist).toHaveBeenLastCalledWith(db, null);
  });

  it("a failure is reported as a failure, and the token is never logged or put in the redirect", async () => {
    leaveWaitlist.mockRejectedValue(new Error("synthetic D1 error"));
    await expect(leaveWaitlistAction(form({ token: "synthetic-leave-token" }))).rejects.toEqual(new Redirected("/waitlist/leave?failed=1"));
    expect(JSON.stringify(log.mock.calls)).not.toContain("synthetic-leave-token");
  });
});
