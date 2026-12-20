import { waitlistPeriods, type Actor, type AdminActor, type SystemActor } from "@storybook-studio/policy";
import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import * as access from "../../src/access";
import {
  AccessDeniedError,
  checkWaitlistLeaveLink,
  confirmWaitlist,
  InvalidInputError,
  joinWaitlist,
  leaveWaitlist,
  parseWaitlistConfig,
  purgeWaitlist,
  WaitlistBusyError,
  WaitlistNotConfiguredError,
  type AccessContext,
  type Database,
  type EmailSender,
  type OutgoingEmail,
} from "../../src/access";
import { hashesMatch, hashSecret, parseToken } from "../../src/access/waitlist/tokens";
import { auditLog, emailContact, waitlistEntry } from "../../src/schema";
import { localD1 } from "./d1";
import { expectNoChildWords, withoutTokens } from "./emailCopy";
import { actors, seed } from "./seed";

// The parent-only waitlist (SS-45), on a local D1 with a fake sender: no real
// email, ever. Joining, confirming and leaving have no actor (a visitor with
// a link), so "allowed" is the right link and "denied" is every other one:
// a made-up link, a link for another address ("cross-family": one visitor's
// link never touches another's row), an expired or replaced one. The nightly
// rule goes through the policy: the retention job only. Synthetic addresses.

let db: Database;
let dispose: () => Promise<void>;

const hour = 3_600_000;
const day = 24 * hour;
const baseURL = "https://app.example.test";
const as = (actor: Actor): AccessContext => ({ db, actor });
const retentionJob: SystemActor = { kind: "system", job: "retention" };
const backupJob: SystemActor = { kind: "system", job: "backup" };
const staff: AdminActor = { kind: "admin", staffId: "staff-synthetic-1" };

function outbox(provider?: "plunk") {
  const sent: OutgoingEmail[] = [];
  const sender: EmailSender = { ...(provider ? { provider } : {}), send: async (m) => void sent.push(m) };
  return { sender, sent };
}

/** The token in the first link of a message that goes to `path`. */
function tokenIn(message: OutgoingEmail | undefined, path: string): string {
  const match = message?.text.match(new RegExp(`${baseURL}${path}\\?token=(\\S+)`));
  if (!match?.[1]) throw new Error(`no ${path} link in the message`);
  return decodeURIComponent(match[1]);
}

async function rows() {
  return db.select().from(waitlistEntry).orderBy(waitlistEntry.email);
}

async function join(sender: EmailSender, email: string, now?: number) {
  return joinWaitlist(db, sender, { email, adultAttested: true, baseURL }, now);
}

beforeEach(async () => {
  ({ db, dispose } = await localD1());
  await seed(db);
});

afterEach(async () => {
  await dispose();
});

describe("joinWaitlist: double opt-in (SS-45)", () => {
  it("allowed: stores the lowercased address as unconfirmed, with hashes only, and emails the link", async () => {
    const { sender, sent } = outbox();
    expect(await join(sender, "  Grown-Up@Example.test ")).toBe("confirmation_sent");
    const [row] = await rows();
    expect(row).toMatchObject({ email: "grown-up@example.test", confirmedAt: null, emailsSent: 1 });
    expect(row!.adultAttestedAt).toBeInstanceOf(Date);
    expect(row!.confirmExpiresAt!.getTime() - row!.createdAt.getTime()).toBe(waitlistPeriods.confirmLinkHours * hour);

    expect(sent).toHaveLength(1);
    expect(sent[0]!.to).toBe("grown-up@example.test");
    const confirm = parseToken(tokenIn(sent[0], "/waitlist/confirm"))!;
    const leave = parseToken(tokenIn(sent[0], "/waitlist/leave"))!;
    expect(confirm.entryId).toBe(row!.id);
    // Only SHA-256 hashes are stored: the secrets exist in the email alone.
    expect(row!.confirmTokenHash).toBe(await hashSecret(confirm.secret));
    expect(row!.leaveTokenHash).toBe(await hashSecret(leave.secret));
    expect(JSON.stringify(row)).not.toContain(confirm.secret);
    expect(JSON.stringify(row)).not.toContain(leave.secret);
  });

  it("the emails say what the schedule says, carry the leave link, and nothing about a child", async () => {
    const { sender, sent } = outbox();
    await join(sender, "grown-up@example.test");
    const message = sent[0]!;
    expect(message.subject).toBe("Confirm your email for the Storybook Studio waitlist");
    expect(message.text).toContain("expires in 24 hours");
    expect(message.text).toContain("delete the address after 7 days");
    expect(message.text).toContain("only email you news about our launch");
    expect(message.html).toContain("/waitlist/leave?token=");
    // The word check runs on the copy with each random token replaced (SS-196),
    // so a token that happens to spell "kid" can't fail it.
    const tokens = [tokenIn(message, "/waitlist/confirm"), tokenIn(message, "/waitlist/leave")];
    for (const body of [message.text, message.html]) {
      for (const token of tokens) expect(withoutTokens(body)).not.toContain(token);
      expectNoChildWords(body);
    }
  });

  it("denied: no row and no email without the adult box, or with something that isn't an email address", async () => {
    const { sender, sent } = outbox();
    await expect(joinWaitlist(db, sender, { email: "grown-up@example.test", adultAttested: false, baseURL })).rejects.toBeInstanceOf(InvalidInputError);
    await expect(joinWaitlist(db, sender, { email: "grown-up@example.test", adultAttested: "yes" as never, baseURL })).rejects.toMatchObject({ field: "adultAttested" });
    for (const bad of ["", "parent@example", "not an email", `${"a".repeat(250)}@example.test`]) {
      await expect(join(sender, bad)).rejects.toMatchObject({ field: "email" });
    }
    expect(await rows()).toEqual([]);
    expect(sent).toEqual([]);
  });

  it("the same address again resends with a new link (the old one stops working), up to the limit, then sends nothing", async () => {
    const { sender, sent } = outbox();
    const now = Date.now();
    expect(await join(sender, "grown-up@example.test", now)).toBe("confirmation_sent");
    expect(await join(sender, "GROWN-UP@example.test", now + 1000)).toBe("confirmation_sent");
    expect(await rows()).toHaveLength(1);
    expect(await confirmWaitlist(db, tokenIn(sent[0], "/waitlist/confirm"), now + 2000)).toEqual({ status: "invalid" });

    expect(await join(sender, "grown-up@example.test", now + 3000)).toBe("confirmation_sent");
    expect(waitlistPeriods.maxConfirmationEmails).toBe(3);
    const before = await rows();
    expect(await join(sender, "grown-up@example.test", now + 4000)).toBe("email_limit_reached");
    expect(sent).toHaveLength(3);
    expect(await rows()).toEqual(before);
    // The newest link still works.
    expect((await confirmWaitlist(db, tokenIn(sent[2], "/waitlist/confirm"), now + 5000)).status).toBe("confirmed");
  });

  it("the limit lifts when its window has passed", async () => {
    const { sender, sent } = outbox();
    const now = Date.now();
    for (let i = 0; i < 3; i++) await join(sender, "grown-up@example.test", now + i);
    expect(await join(sender, "grown-up@example.test", now + waitlistPeriods.confirmationEmailWindowHours * hour - 1)).toBe("email_limit_reached");
    expect(await join(sender, "grown-up@example.test", now + waitlistPeriods.confirmationEmailWindowHours * hour)).toBe("confirmation_sent");
    expect(sent).toHaveLength(4);
    expect((await rows())[0]).toMatchObject({ emailsSent: 1 });
  });

  it("an address already on the list gets a note with a fresh leave link, not a new confirmation, and stays confirmed", async () => {
    const { sender, sent } = outbox();
    const now = Date.now();
    await join(sender, "grown-up@example.test", now);
    await confirmWaitlist(db, tokenIn(sent[0], "/waitlist/confirm"), now + 1);
    const [confirmed] = await rows();

    expect(await join(sender, "grown-up@example.test", now + 2)).toBe("already_joined_sent");
    expect(sent[1]!.subject).toBe("You’re already on the Storybook Studio waitlist");
    expect(sent[1]!.text).not.toContain("/waitlist/confirm");
    const leaveToken = tokenIn(sent[1], "/waitlist/leave");
    for (const body of [sent[1]!.text, sent[1]!.html]) {
      expect(withoutTokens(body)).not.toContain(leaveToken);
      expectNoChildWords(body);
    }
    const [after] = await rows();
    expect(after).toMatchObject({ confirmedAt: confirmed!.confirmedAt, createdAt: confirmed!.createdAt, adultAttestedAt: confirmed!.adultAttestedAt });
    // The older email's leave link is replaced by the new one.
    expect(await checkWaitlistLeaveLink(db, tokenIn(sent[0], "/waitlist/leave"))).toBe(false);
    expect(await checkWaitlistLeaveLink(db, tokenIn(sent[1], "/waitlist/leave"))).toBe(true);
  });

  it("a Plunk recipient is recorded in email_contact before the send (SS-180); the local outbox isn't", async () => {
    const plunk = outbox("plunk");
    await join(plunk.sender, "grown-up@example.test");
    expect((await db.select().from(emailContact)).map((r) => r.email)).toEqual(["grown-up@example.test"]);
    await join(outbox().sender, "other-grown-up@example.test");
    expect(await db.select().from(emailContact)).toHaveLength(1);
  });

  it("a failed first send throws: the address stays unconfirmed, with no working link and no send counted", async () => {
    const failing: EmailSender = { send: async () => Promise.reject(new Error("synthetic send failure")) };
    await expect(join(failing, "grown-up@example.test")).rejects.toThrow("synthetic send failure");
    expect(await rows()).toMatchObject([{ confirmedAt: null, emailsSent: 0, confirmTokenHash: null, confirmExpiresAt: null, leaveTokenHash: null }]);
  });

  it("a failed resend keeps the links already delivered working, and doesn't use up the address's emails", async () => {
    const { sender, sent } = outbox();
    const failing: EmailSender = { send: async () => Promise.reject(new Error("synthetic send failure")) };
    const now = Date.now();
    await join(sender, "grown-up@example.test", now);
    const delivered = (await rows())[0]!;
    for (let i = 1; i <= 5; i++) await expect(join(failing, "grown-up@example.test", now + i)).rejects.toThrow("synthetic send failure");
    expect(await rows()).toMatchObject([
      { emailsSent: 1, confirmTokenHash: delivered.confirmTokenHash, confirmExpiresAt: delivered.confirmExpiresAt, leaveTokenHash: delivered.leaveTokenHash },
    ]);
    expect(await checkWaitlistLeaveLink(db, tokenIn(sent[0], "/waitlist/leave"))).toBe(true);
    expect((await confirmWaitlist(db, tokenIn(sent[0], "/waitlist/confirm"), now + 10)).status).toBe("confirmed");

    // Confirmed: a failed "already on the list" email keeps the delivered leave link too.
    await expect(join(failing, "grown-up@example.test", now + 20)).rejects.toThrow("synthetic send failure");
    expect((await rows())[0]).toMatchObject({ emailsSent: 1, leaveTokenHash: delivered.leaveTokenHash });
    expect(await leaveWaitlist(db, tokenIn(sent[0], "/waitlist/leave"))).toBe("left");
  });

  it("a failed send doesn't undo a newer submit that replaced its links meanwhile", async () => {
    const { sender, sent } = outbox();
    const now = Date.now();
    await join(sender, "grown-up@example.test", now);
    // The second submit's send fails, but only after a third submit has gone out.
    const slow: EmailSender = {
      send: async () => {
        await join(sender, "grown-up@example.test", now + 2);
        throw new Error("synthetic send failure");
      },
    };
    await expect(join(slow, "grown-up@example.test", now + 1)).rejects.toThrow("synthetic send failure");
    expect((await rows())[0]).toMatchObject({ emailsSent: 3 });
    expect((await confirmWaitlist(db, tokenIn(sent[1], "/waitlist/confirm"), now + 3)).status).toBe("confirmed");
  });

  it("the hourly cap holds when new addresses arrive at the same moment", async () => {
    const { sender, sent } = outbox();
    const now = Date.now();
    const at = new Date(now - 60_000);
    const filler = Array.from({ length: waitlistPeriods.maxNewAddressesPerHour - 2 }, (_, i) => ({
      email: `filler-${i}@example.test`,
      adultAttestedAt: at,
      createdAt: at,
      emailWindowStartedAt: at,
    }));
    for (let i = 0; i < filler.length; i += 10) await db.insert(waitlistEntry).values(filler.slice(i, i + 10));
    // Room for two more; six arrive together.
    const results = await Promise.allSettled(Array.from({ length: 6 }, (_, i) => join(sender, `together-${i}@example.test`, now)));
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(2);
    expect(results.filter((r) => r.status === "rejected" && r.reason instanceof WaitlistBusyError)).toHaveLength(4);
    expect(await rows()).toHaveLength(waitlistPeriods.maxNewAddressesPerHour);
    expect(sent).toHaveLength(2);
  });

  it("denied: past the hourly cap a new address is refused and nothing is stored; a known address still gets its email", async () => {
    const { sender, sent } = outbox();
    const now = Date.now();
    const at = new Date(now - 60_000);
    const filler = Array.from({ length: waitlistPeriods.maxNewAddressesPerHour }, (_, i) => ({
      email: `filler-${i}@example.test`,
      adultAttestedAt: at,
      createdAt: at,
      emailWindowStartedAt: at,
    }));
    for (let i = 0; i < filler.length; i += 10) await db.insert(waitlistEntry).values(filler.slice(i, i + 10));
    await expect(join(sender, "grown-up@example.test", now)).rejects.toBeInstanceOf(WaitlistBusyError);
    expect(await rows()).toHaveLength(waitlistPeriods.maxNewAddressesPerHour);
    expect(await join(sender, "filler-0@example.test", now)).toBe("confirmation_sent");
    // At once, from many visitors: none gets past the cap (it is checked in the insert itself).
    const burst = await Promise.allSettled(Array.from({ length: 5 }, (_, i) => join(sender, `burst-${i}@example.test`, now)));
    expect(burst.every((r) => r.status === "rejected" && r.reason instanceof WaitlistBusyError)).toBe(true);
    expect(await rows()).toHaveLength(waitlistPeriods.maxNewAddressesPerHour);
    // An hour on, the cap has room again.
    expect(await join(sender, "grown-up@example.test", now + hour)).toBe("confirmation_sent");
    expect(sent).toHaveLength(2);
  });
});

describe("confirmWaitlist: the link in the email (SS-45)", () => {
  it("allowed: the link puts the address on the list; opening it again changes nothing", async () => {
    const { sender, sent } = outbox();
    const now = Date.now();
    await join(sender, "grown-up@example.test", now);
    const token = tokenIn(sent[0], "/waitlist/confirm");
    expect(await confirmWaitlist(db, token, now + 1000)).toEqual({ status: "confirmed", email: "grown-up@example.test" });
    const [row] = await rows();
    expect(row!.confirmedAt!.getTime()).toBe(now + 1000);
    expect(await confirmWaitlist(db, token, now + 2000)).toEqual({ status: "already_confirmed", email: "grown-up@example.test" });
    expect((await rows())[0]!.confirmedAt!.getTime()).toBe(now + 1000);
  });

  it("denied: an expired link confirms nothing", async () => {
    const { sender, sent } = outbox();
    const now = Date.now();
    await join(sender, "grown-up@example.test", now);
    const token = tokenIn(sent[0], "/waitlist/confirm");
    expect(await confirmWaitlist(db, token, now + waitlistPeriods.confirmLinkHours * hour)).toEqual({ status: "expired" });
    expect((await rows())[0]!.confirmedAt).toBeNull();
    expect((await confirmWaitlist(db, token, now + waitlistPeriods.confirmLinkHours * hour - 1)).status).toBe("confirmed");
  });

  /** The database, running `before` once, just ahead of the first UPDATE (after confirmWaitlist has read the row). */
  function racing(before: () => Promise<unknown>): Database {
    let done = false;
    return new Proxy(db, {
      get(target, property, receiver) {
        if (property !== "update" || done) return Reflect.get(target, property, receiver);
        return (...args: Parameters<Database["update"]>) => {
          done = true;
          const builder = target.update(...args);
          return {
            set: (values: never) => {
              const query = builder.set(values);
              return {
                where: (condition: never) => ({
                  returning: async (fields: never) => {
                    await before();
                    return (query.where(condition) as unknown as { returning(f: never): Promise<unknown[]> }).returning(fields);
                  },
                }),
              };
            },
          };
        };
      },
    }) as Database;
  }

  it("a link that loses a race never claims the address is on the list unless it is", async () => {
    const { sender, sent } = outbox();
    const now = Date.now();

    // A newer email replaces the link between the read and the write: not confirmed.
    await join(sender, "replaced@example.test", now);
    const replaced = tokenIn(sent[0], "/waitlist/confirm");
    expect(await confirmWaitlist(racing(() => join(sender, "replaced@example.test", now + 1)), replaced, now + 2)).toEqual({ status: "invalid" });
    expect((await rows()).find((r) => r.email === "replaced@example.test")?.confirmedAt).toBeNull();

    // The address leaves between the read and the write: not confirmed, and no address shown.
    await join(sender, "leaving@example.test", now);
    const leaving = sent.at(-1);
    expect(await confirmWaitlist(racing(() => leaveWaitlist(db, tokenIn(leaving, "/waitlist/leave"))), tokenIn(leaving, "/waitlist/confirm"), now + 2)).toEqual({ status: "invalid" });

    // The same link opened twice at once: the other one confirmed it, so it is on the list.
    await join(sender, "twice@example.test", now);
    const twice = tokenIn(sent.at(-1), "/waitlist/confirm");
    expect(await confirmWaitlist(racing(() => confirmWaitlist(db, twice, now + 1)), twice, now + 2)).toEqual({ status: "already_confirmed", email: "twice@example.test" });
  });

  it("denied: a made-up, malformed or tampered link, and never an address in the answer", async () => {
    const { sender, sent } = outbox();
    await join(sender, "grown-up@example.test");
    const real = parseToken(tokenIn(sent[0], "/waitlist/confirm"))!;
    const tampered = `${real.entryId}.${real.secret.slice(0, -1)}${real.secret.endsWith("A") ? "B" : "A"}`;
    for (const bad of [tampered, `${crypto.randomUUID()}.${real.secret}`, real.entryId, real.secret, "", "x.y", undefined, null, 7, ["a"], `${real.entryId}.${real.secret}extra`]) {
      expect(await confirmWaitlist(db, bad)).toEqual({ status: "invalid" });
    }
    expect((await rows())[0]!.confirmedAt).toBeNull();
  });

  it("denied, across visitors: one address's link never confirms, names or removes another address", async () => {
    const a = outbox();
    const b = outbox();
    await join(a.sender, "grown-up-a@example.test");
    await join(b.sender, "grown-up-b@example.test");
    const tokenA = parseToken(tokenIn(a.sent[0], "/waitlist/confirm"))!;
    const tokenB = parseToken(tokenIn(b.sent[0], "/waitlist/confirm"))!;
    // A's secret on B's row, and the leave secret used as a confirm secret.
    expect(await confirmWaitlist(db, `${tokenB.entryId}.${tokenA.secret}`)).toEqual({ status: "invalid" });
    expect(await confirmWaitlist(db, tokenIn(a.sent[0], "/waitlist/leave"))).toEqual({ status: "invalid" });
    expect(await leaveWaitlist(db, `${tokenB.entryId}.${parseToken(tokenIn(a.sent[0], "/waitlist/leave"))!.secret}`)).toBe("invalid");
    expect(await leaveWaitlist(db, tokenIn(a.sent[0], "/waitlist/confirm"))).toBe("invalid");

    expect(await confirmWaitlist(db, `${tokenA.entryId}.${tokenA.secret}`)).toMatchObject({ status: "confirmed", email: "grown-up-a@example.test" });
    expect((await rows()).map((r) => [r.email, r.confirmedAt !== null])).toEqual([
      ["grown-up-a@example.test", true],
      ["grown-up-b@example.test", false],
    ]);
  });
});

describe("leaveWaitlist: the link in every waitlist email (SS-45)", () => {
  it("allowed: checking the link deletes nothing; leaving deletes the row, once", async () => {
    const { sender, sent } = outbox();
    await join(sender, "grown-up@example.test");
    await join(sender, "other-grown-up@example.test");
    await confirmWaitlist(db, tokenIn(sent[0], "/waitlist/confirm"));
    const token = tokenIn(sent[0], "/waitlist/leave");
    expect(await checkWaitlistLeaveLink(db, token)).toBe(true);
    expect(await rows()).toHaveLength(2);
    expect(await leaveWaitlist(db, token)).toBe("left");
    expect((await rows()).map((r) => r.email)).toEqual(["other-grown-up@example.test"]);
    expect(await leaveWaitlist(db, token)).toBe("invalid");
    expect(await checkWaitlistLeaveLink(db, token)).toBe(false);
  });

  it("allowed: an unconfirmed address can be removed too", async () => {
    const { sender, sent } = outbox();
    await join(sender, "grown-up@example.test");
    expect(await leaveWaitlist(db, tokenIn(sent[0], "/waitlist/leave"))).toBe("left");
    expect(await rows()).toEqual([]);
  });

  it("denied: a made-up or malformed link removes nothing", async () => {
    const { sender } = outbox();
    await join(sender, "grown-up@example.test");
    const [row] = await rows();
    for (const bad of [`${row!.id}.${"A".repeat(43)}`, `${crypto.randomUUID()}.${"A".repeat(43)}`, row!.id, "", undefined, null, {}]) {
      expect(await checkWaitlistLeaveLink(db, bad)).toBe(false);
      expect(await leaveWaitlist(db, bad)).toBe("invalid");
    }
    expect(await rows()).toHaveLength(1);
  });
});

describe("token comparison", () => {
  it("matches only the same hash, and never a missing or shorter one", async () => {
    const hash = await hashSecret("synthetic-secret");
    expect(hashesMatch(hash, hash)).toBe(true);
    expect(hashesMatch(await hashSecret("another-secret"), hash)).toBe(false);
    expect(hashesMatch(null, hash)).toBe(false);
    expect(hashesMatch(undefined, hash)).toBe(false);
    expect(hashesMatch(hash.slice(0, 10), hash)).toBe(false);
    expect(hashesMatch("0".repeat(hash.length), "0".repeat(hash.length))).toBe(true);
    expect(hashesMatch(null, "0".repeat(hash.length))).toBe(false);
  });
});

describe("purgeWaitlist (the nightly rule, retention.purgeWaitlist)", () => {
  async function seedEntries(now: number) {
    const entry = (email: string, createdAgo: number, confirmedAgo: number | null, expiresIn: number | null) => ({
      email,
      adultAttestedAt: new Date(now - createdAgo),
      createdAt: new Date(now - createdAgo),
      confirmedAt: confirmedAgo === null ? null : new Date(now - confirmedAgo),
      confirmTokenHash: expiresIn === null ? null : "synthetic-hash",
      confirmExpiresAt: expiresIn === null ? null : new Date(now + expiresIn),
      emailWindowStartedAt: new Date(now - createdAgo),
    });
    await db.insert(waitlistEntry).values([
      entry("fresh-unconfirmed@example.test", hour, null, 23 * hour),
      entry("stale-link@example.test", 2 * day, null, -day),
      entry("almost-7-days@example.test", 7 * day - 1, null, -6 * day),
      entry("unconfirmed-7-days@example.test", 7 * day, null, -6 * day),
      entry("confirmed-recent@example.test", 30 * day, 29 * day, -29 * day),
      entry("confirmed-almost-24-months@example.test", 731 * day, 730 * day - 1, null),
      entry("confirmed-24-months@example.test", 731 * day, 730 * day, null),
    ]);
  }

  it("allowed: the retention job deletes unconfirmed addresses after 7 days and confirmed ones after 24 months, and clears expired links", async () => {
    const now = Date.now();
    await seedEntries(now);
    expect(await purgeWaitlist(as(retentionJob), now)).toEqual({ unconfirmed: 1, expired: 1, linksCleared: 3 });
    const left = await rows();
    expect(left.map((r) => r.email)).toEqual([
      "almost-7-days@example.test",
      "confirmed-almost-24-months@example.test",
      "confirmed-recent@example.test",
      "fresh-unconfirmed@example.test",
      "stale-link@example.test",
    ]);
    expect(left.filter((r) => r.confirmTokenHash !== null).map((r) => r.email)).toEqual(["fresh-unconfirmed@example.test"]);
    // Idempotent.
    expect(await purgeWaitlist(as(retentionJob), now)).toEqual({ unconfirmed: 0, expired: 0, linksCleared: 0 });
  });

  it("denied: a parent (even with the PIN), a child, staff and the other jobs; nothing is deleted and the denial is audited", async () => {
    const now = Date.now();
    await seedEntries(now);
    await expect(purgeWaitlist(as({ ...actors.parentA, grownUpPinVerified: true }), now)).rejects.toMatchObject({ reason: "system_only" });
    await expect(purgeWaitlist(as(actors.coAuthorB), now)).rejects.toMatchObject({ reason: "system_only" });
    await expect(purgeWaitlist(as(actors.childA), now)).rejects.toBeInstanceOf(AccessDeniedError);
    await expect(purgeWaitlist(as(staff), now)).rejects.toMatchObject({ reason: "system_only" });
    await expect(purgeWaitlist(as(backupJob), now)).rejects.toMatchObject({ reason: "system_not_allowed" });
    await expect(purgeWaitlist(as({ kind: "system", job: "print" }), now)).rejects.toMatchObject({ reason: "system_not_allowed" });
    expect(await rows()).toHaveLength(7);
    const denials = await db.select().from(auditLog).where(eq(auditLog.action, "authz.denied"));
    expect(denials).toHaveLength(6);
    for (const denial of denials) {
      expect(denial).toMatchObject({ resourceType: "waitlist_entry", resourceId: null });
      expect(JSON.stringify(denial)).not.toContain("example.test");
    }
  });
});

describe("nobody reads the list (SS-45)", () => {
  it("the data-access layer exports no function that lists or exports waitlist addresses", () => {
    const names = Object.keys(access).filter((name) => /waitlist/i.test(name));
    expect(names.sort()).toEqual(
      [
        "checkWaitlistLeaveLink",
        "confirmWaitlist",
        "joinWaitlist",
        "leaveWaitlist",
        "parseWaitlistConfig",
        "purgeWaitlist",
        "WaitlistBusyError",
        "waitlistConfirmPath",
        "waitlistEmail",
        "waitlistLeavePath",
        "WaitlistNotConfiguredError",
      ].sort(),
    );
  });
});

describe("parseWaitlistConfig: fails closed (SS-45)", () => {
  const { sender } = outbox();
  const good = { APP_ENV: "staging", APP_URL: "https://app.example.test", TURNSTILE_SECRET_KEY: "synthetic-turnstile-secret", WAITLIST_OPEN: "true" };

  it("allowed: every setting present and the switch on", () => {
    expect(parseWaitlistConfig(good, sender)).toMatchObject({ appEnv: "staging", baseURL: "https://app.example.test", turnstileAllowedHostnames: ["app.example.test"] });
    expect(parseWaitlistConfig({ ...good, APP_ENV: "local", APP_URL: "http://localhost:3000" }, sender).turnstileAllowedHostnames).toEqual([]);
  });

  it("denied: the switch off or missing, no sender, a missing secret, or plain http outside local", () => {
    const missing = (raw: Record<string, unknown>, email: EmailSender | null = sender) => {
      try {
        parseWaitlistConfig(raw, email ?? undefined);
      } catch (error) {
        if (error instanceof WaitlistNotConfiguredError) return error.missing;
        throw error;
      }
      return null;
    };
    expect(missing({ ...good, WAITLIST_OPEN: "false" })).toEqual(["WAITLIST_OPEN"]);
    expect(missing({ ...good, WAITLIST_OPEN: undefined })).toEqual(["WAITLIST_OPEN"]);
    expect(missing({ ...good, WAITLIST_OPEN: true })).toEqual(["WAITLIST_OPEN"]);
    expect(missing(good, null)).toEqual(["email sender"]);
    expect(missing({ ...good, TURNSTILE_SECRET_KEY: "" })).toEqual(["TURNSTILE_SECRET_KEY"]);
    expect(missing({ ...good, APP_URL: "http://app.example.test" })).toEqual(["APP_URL"]);
    expect(missing({})).toEqual(expect.arrayContaining(["APP_ENV", "APP_URL", "TURNSTILE_SECRET_KEY", "WAITLIST_OPEN"]));
    // Setting names only: never a value.
    expect(JSON.stringify(missing({ ...good, WAITLIST_OPEN: "false" }))).not.toContain("synthetic-turnstile-secret");
  });
});
