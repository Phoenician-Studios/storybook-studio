import type { Actor, AdminActor, SystemActor } from "@storybook-studio/policy";
import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { AccessDeniedError, deleteEmailContacts, EmailContactsNotConfiguredError, type AccessContext, type Database, type EmailContactDeleter, type EmailSender } from "../../src/access";
import { emailContactSettleMs, recordEmailContact, trackedSender } from "../../src/access/emailContacts";
import { auditLog, emailContact, family, parentUser } from "../../src/schema";
import { localD1 } from "./d1";
import { actors, seed } from "./seed";

// Parents' contacts at the email provider (SS-180), on a local D1, with a fake
// Plunk deleter: no real Plunk call, ever. Recording each recipient before a
// send, and the nightly rule (`retention.deleteEmailContacts`, the retention
// job only): allowed, denied, cross-family (a held family's contacts stay,
// another family's go) and the failure paths. Synthetic addresses only.

let db: Database;
let dispose: () => Promise<void>;

const day = 86_400_000;
const as = (actor: Actor): AccessContext => ({ db, actor });
const retentionJob: SystemActor = { kind: "system", job: "retention" };
const backupJob: SystemActor = { kind: "system", job: "backup" };
const staff: AdminActor = { kind: "admin", staffId: "staff-synthetic-1" };

/** A fake Plunk project: the addresses that have a contact. */
function fakeDeleter(contacts: string[], fail: readonly string[] = []) {
  const store = new Set(contacts);
  const asked: string[] = [];
  const deleter: EmailContactDeleter = {
    async deleteContact(address) {
      asked.push(address);
      if (fail.includes(address)) throw Object.assign(new Error("synthetic outage"), { name: "EmailContactError", code: "INTERNAL_SERVER_ERROR" });
      return store.delete(address) ? "deleted" : "not_found";
    },
  };
  return { deleter, store, asked };
}

async function rows() {
  return db.select().from(emailContact).orderBy(emailContact.email);
}

beforeEach(async () => {
  ({ db, dispose } = await localD1());
  await seed(db);
});

afterEach(async () => {
  await dispose();
});

describe("trackedSender / recordEmailContact (SS-180)", () => {
  it("records a Plunk recipient (lowercased) before the send, and moves its time on each send", async () => {
    const order: string[] = [];
    const plunk: EmailSender = {
      provider: "plunk",
      send: async (m) => {
        order.push(`send:${(await rows()).map((r) => r.email).join(",")}`);
        if (m.to.startsWith("fail")) throw new Error("synthetic send failure");
      },
    };
    const sender = trackedSender(db, plunk);
    await sender.send({ to: "Parent-A@Example.test", subject: "s", text: "t", html: "<p>t</p>" });
    expect(order).toEqual(["send:parent-a@example.test"]);
    const [first] = await rows();
    expect(first).toMatchObject({ email: "parent-a@example.test", provider: "plunk", deleteRequestedAt: null, attempts: 0 });

    // A send that fails still leaves the row: the contact may exist at Plunk.
    await expect(sender.send({ to: "fail-synthetic@example.test", subject: "s", text: "t", html: "<p>t</p>" })).rejects.toThrow();
    expect((await rows()).map((r) => r.email)).toEqual(["fail-synthetic@example.test", "parent-a@example.test"]);
  });

  it("leaves other senders (the local outbox) untracked", async () => {
    const outbox: EmailSender = { send: async () => undefined };
    expect(trackedSender(db, outbox)).toBe(outbox);
    expect(trackedSender(db, undefined)).toBeUndefined();
    await outbox.send({ to: "parent-a@example.test", subject: "s", text: "t", html: "t" });
    expect(await rows()).toEqual([]);
  });

  it("a new email cancels a pending deletion (the address is a parent's again)", async () => {
    await recordEmailContact(db, "parent-a@example.test", "plunk", Date.now() - 10 * day);
    await db.update(emailContact).set({ deleteRequestedAt: new Date(), attempts: 2, lastErrorCode: "X" });
    await recordEmailContact(db, "parent-a@example.test", "plunk");
    const [row] = await rows();
    expect(row).toMatchObject({ deleteRequestedAt: null, attempts: 0, lastErrorCode: null });
    expect(row!.lastEmailedAt.getTime()).toBeGreaterThan(Date.now() - day);
  });
});

describe("deleteEmailContacts (the nightly rule, retention.deleteEmailContacts)", () => {
  it("allowed: deletes what is due at Plunk, then the row; keeps what isn't due", async () => {
    const now = Date.now();
    // Due: a deleted account's address, an address no parent has (unfinished sign-up), one idle 24 months.
    await recordEmailContact(db, "deleted-synthetic@example.test", "plunk", now - day);
    await db.update(emailContact).set({ deleteRequestedAt: new Date(now - 1000) }).where(eq(emailContact.email, "deleted-synthetic@example.test"));
    await recordEmailContact(db, "orphan-synthetic@example.test", "plunk", now - day);
    await recordEmailContact(db, "parent-a@example.test", "plunk", now - 731 * day);
    // Not due: an active parent emailed recently, and one emailed just inside 24 months.
    await recordEmailContact(db, "parent-b@example.test", "plunk", now - day);
    await recordEmailContact(db, "parent-c@example.test", "plunk", now - 729 * day);
    const plunk = fakeDeleter(["deleted-synthetic@example.test", "parent-a@example.test", "parent-b@example.test", "parent-c@example.test"]);

    expect(await deleteEmailContacts(as(retentionJob), plunk.deleter, now)).toEqual({ deleted: 3, held: 0, failed: 0 });
    expect(plunk.asked.sort()).toEqual(["deleted-synthetic@example.test", "orphan-synthetic@example.test", "parent-a@example.test"]);
    expect([...plunk.store].sort()).toEqual(["parent-b@example.test", "parent-c@example.test"]);
    expect((await rows()).map((r) => r.email)).toEqual(["parent-b@example.test", "parent-c@example.test"]);
    // Idempotent: nothing more to do.
    expect(await deleteEmailContacts(as(retentionJob), plunk.deleter, now)).toEqual({ deleted: 0, held: 0, failed: 0 });
    // No address in the audit log.
    expect(JSON.stringify(await db.select().from(auditLog))).not.toContain("example.test");
  });

  it("a failed Plunk call keeps the row with the error code and counts it; the next run retries", async () => {
    const now = Date.now();
    await recordEmailContact(db, "orphan-1-synthetic@example.test", "plunk", now - day);
    await recordEmailContact(db, "orphan-2-synthetic@example.test", "plunk", now - day);
    const down = fakeDeleter(["orphan-1-synthetic@example.test", "orphan-2-synthetic@example.test"], ["orphan-1-synthetic@example.test"]);
    expect(await deleteEmailContacts(as(retentionJob), down.deleter, now)).toEqual({ deleted: 1, held: 0, failed: 1 });
    const [left] = await rows();
    expect(left).toMatchObject({ email: "orphan-1-synthetic@example.test", attempts: 1, lastErrorCode: "INTERNAL_SERVER_ERROR" });
    expect(left!.lastAttemptAt?.getTime()).toBe(now);

    const up = fakeDeleter(["orphan-1-synthetic@example.test"]);
    expect(await deleteEmailContacts(as(retentionJob), up.deleter, now)).toEqual({ deleted: 1, held: 0, failed: 0 });
    expect(await rows()).toEqual([]);
  });

  it("keeps the row when an email went to the address while Plunk was deleting it", async () => {
    const now = Date.now();
    await recordEmailContact(db, "orphan-synthetic@example.test", "plunk", now - day);
    const racing: EmailContactDeleter = {
      async deleteContact(address) {
        await recordEmailContact(db, address, "plunk", now);
        return "deleted";
      },
    };
    expect(await deleteEmailContacts(as(retentionJob), racing, now)).toEqual({ deleted: 1, held: 0, failed: 0 });
    expect((await rows()).map((r) => r.lastEmailedAt.getTime())).toEqual([now]);
  });

  it("waits while a send may be in flight: a due row emailed within the last hour is left for the next night (Codex P2)", async () => {
    const now = Date.now();
    // Recorded just before a send that hasn't finished yet; the account is then deleted.
    await recordEmailContact(db, "inflight-synthetic@example.test", "plunk", now - 60_000);
    await db.update(emailContact).set({ deleteRequestedAt: new Date(now) });
    const plunk = fakeDeleter([]);
    expect(await deleteEmailContacts(as(retentionJob), plunk.deleter, now)).toEqual({ deleted: 0, held: 0, failed: 0 });
    expect(plunk.asked).toEqual([]);
    expect(await rows()).toHaveLength(1);
    // The send finished and created the contact; the next night deletes it.
    plunk.store.add("inflight-synthetic@example.test");
    expect(await deleteEmailContacts(as(retentionJob), plunk.deleter, now + emailContactSettleMs)).toEqual({ deleted: 1, held: 0, failed: 0 });
    expect(plunk.store.size).toBe(0);
    expect(await rows()).toEqual([]);
  });

  it("with contacts due and no Plunk configured, fails loudly and keeps them; with none due, does nothing", async () => {
    expect(await deleteEmailContacts(as(retentionJob), undefined)).toEqual({ deleted: 0, held: 0, failed: 0 });
    await recordEmailContact(db, "orphan-synthetic@example.test", "plunk", Date.now() - day);
    await expect(deleteEmailContacts(as(retentionJob), undefined)).rejects.toBeInstanceOf(EmailContactsNotConfiguredError);
    expect(await rows()).toHaveLength(1);
  });

  it("denied: parents (even with the PIN), staff and other jobs; nothing is deleted", async () => {
    await recordEmailContact(db, "orphan-synthetic@example.test", "plunk", Date.now() - day);
    const plunk = fakeDeleter(["orphan-synthetic@example.test"]);
    await expect(deleteEmailContacts(as({ ...actors.parentA, grownUpPinVerified: true }), plunk.deleter)).rejects.toMatchObject({ reason: "system_only" });
    await expect(deleteEmailContacts(as(staff), plunk.deleter)).rejects.toMatchObject({ reason: "system_only" });
    await expect(deleteEmailContacts(as(backupJob), plunk.deleter)).rejects.toBeInstanceOf(AccessDeniedError);
    await expect(deleteEmailContacts(as({ kind: "system", job: "print" }), plunk.deleter)).rejects.toMatchObject({ reason: "system_not_allowed" });
    expect(plunk.asked).toEqual([]);
    expect(await rows()).toHaveLength(1);
  });

  it("cross-family: a family on legal hold keeps its parents' contacts; another family's due contact still goes", async () => {
    const now = Date.now();
    await db.update(family).set({ legalHold: true }).where(eq(family.id, actors.parentA.familyId));
    await recordEmailContact(db, "parent-a@example.test", "plunk", now - 800 * day);
    await recordEmailContact(db, "parent-b@example.test", "plunk", now - 800 * day);
    const plunk = fakeDeleter(["parent-a@example.test", "parent-b@example.test"]);
    expect(await deleteEmailContacts(as(retentionJob), plunk.deleter, now)).toEqual({ deleted: 1, held: 1, failed: 0 });
    expect(plunk.asked).toEqual(["parent-b@example.test"]);
    expect((await rows()).map((r) => r.email)).toEqual(["parent-a@example.test"]);
  });

  it("matches a parent's address whatever its case in parent_user", async () => {
    const now = Date.now();
    await db.update(parentUser).set({ email: "Parent-A@Example.test" }).where(eq(parentUser.id, actors.parentA.parentUserId));
    await recordEmailContact(db, "parent-a@example.test", "plunk", now - day);
    expect(await deleteEmailContacts(as(retentionJob), fakeDeleter([]).deleter, now)).toEqual({ deleted: 0, held: 0, failed: 0 });
    expect(await rows()).toHaveLength(1);
  });

  it("the table only takes lowercased addresses and known providers", async () => {
    await expect(db.insert(emailContact).values({ email: "Upper@example.test", provider: "plunk", lastEmailedAt: new Date() })).rejects.toThrow();
    await expect(db.insert(emailContact).values({ email: "x@example.test", provider: "other" as "plunk", lastEmailedAt: new Date() })).rejects.toThrow();
  });
});
