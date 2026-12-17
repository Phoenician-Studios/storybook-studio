import type { Actor } from "@storybook-studio/policy";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  AccessDeniedError,
  getTurn,
  InvalidInputError,
  listFamilyTurns,
  listTurnCandidates,
  passTurn,
  setBookContributor,
  type AccessContext,
  type Database,
  type EmailSender,
  type OutgoingEmail,
} from "../../src/access";
import { auditLog, bookTurn, parentUser } from "../../src/schema";
import { localD1 } from "./d1";
import { actors, ids, revoke, seed } from "./seed";

// "Your turn" (SS-89), against a local D1: who may pass the turn, who may be
// next, and that alerts go only to grown-ups, with no child content.
// Synthetic data only.

let db: Database;
let dispose: () => Promise<void>;
const as = (actor: Actor): AccessContext => ({ db, actor });
const admin: Actor = { kind: "admin", staffId: "staff-1" };
const childA = { kind: "child", childProfileId: ids.childA } as const;
const parentA = { kind: "parent", parentUserId: ids.parentA } as const;
const secondParent = "parent-a-second";

let sent: OutgoingEmail[] = [];
const outbox: EmailSender = {
  async send(message) {
    sent.push(message);
  },
};
const failing: EmailSender = {
  async send() {
    throw new Error("provider down");
  },
};

const auditCount = async () => (await db.select({ id: auditLog.id }).from(auditLog)).length;
async function expectDenied(run: () => Promise<unknown>, reason: string) {
  const before = await auditCount();
  const error = await run().then(
    () => null,
    (e: unknown) => e,
  );
  expect(error).toBeInstanceOf(AccessDeniedError);
  expect((error as AccessDeniedError).reason).toBe(reason);
  expect(await auditCount()).toBe(before + 1);
}

beforeAll(async () => {
  ({ db, dispose } = await localD1());
  await seed(db);
  // A second grown-up in family A, so "the family's parents" is more than the one passing the turn.
  await db.insert(parentUser).values({ id: secondParent, familyId: ids.famA, name: "Parent A Two", email: "parent-a-two@example.test" });
}, 60_000);

afterAll(async () => {
  await dispose();
});

beforeEach(async () => {
  sent = [];
  await db.delete(bookTurn);
});

function noChildContent(message: OutgoingEmail) {
  const all = `${message.subject} ${message.text} ${message.html}`;
  for (const secret of ["Kid A", "Kid S", "Synthetic Book A", "Parent A", "Parent B"]) expect(all).not.toContain(secret);
}

describe("passTurn", () => {
  it("allowed: the parent passes the turn to a child; the family's other parent is told, never the child, with no names or title", async () => {
    const { turn, alerts } = await passTurn(as(actors.parentA), ids.bookA, { next: childA, pageNumber: 2, task: "draw" }, { email: outbox });
    expect(turn).toMatchObject({ bookId: ids.bookA, next: childA, pageNumber: 2, task: "draw", isMine: false });
    expect(alerts).toEqual({ sent: 1, failed: 0 });
    expect(sent.map((m) => m.to)).toEqual(["parent-a-two@example.test"]);
    expect(sent[0]?.subject).toBe("A child in your family has a turn");
    noChildContent(sent[0]!);
    // The child sees it's their turn, inside the app.
    expect(await getTurn(as(actors.childA), ids.bookA)).toMatchObject({ next: childA, pageNumber: 2, isMine: true });
  });

  it("allowed: a child passes the turn to a grown-up; that grown-up is emailed", async () => {
    const { alerts } = await passTurn(as(actors.childA), ids.bookA, { next: parentA, pageNumber: null, task: "write" }, { email: outbox });
    expect(alerts).toEqual({ sent: 1, failed: 0 });
    expect(sent.map((m) => m.to)).toEqual(["parent-a@example.test"]);
    expect(sent[0]?.subject).toBe("It’s your turn on a book");
    noChildContent(sent[0]!);
    expect(await getTurn(as(actors.parentA), ids.bookA)).toMatchObject({ next: parentA, pageNumber: null, task: "write", isMine: true });
  });

  it("allowed: an invited co-author passes it to a child; the family's parents are told, not the co-author", async () => {
    await passTurn(as(actors.coAuthorB), ids.bookA, { next: childA, pageNumber: 1, task: "any" }, { email: outbox });
    expect(sent.map((m) => m.to).sort()).toEqual(["parent-a-two@example.test", "parent-a@example.test"]);
  });

  it("passing to yourself, or with no email set up, sends nothing; a failed email doesn't undo the turn", async () => {
    expect((await passTurn(as(actors.parentA), ids.bookA, { next: parentA, pageNumber: null, task: "any" }, { email: outbox })).alerts).toEqual({ sent: 0, failed: 0 });
    expect((await passTurn(as(actors.parentA), ids.bookA, { next: childA, pageNumber: null, task: "any" })).alerts).toEqual({ sent: 0, failed: 0 });
    const { alerts } = await passTurn(as(actors.childA), ids.bookA, { next: parentA, pageNumber: null, task: "write" }, { email: failing });
    expect(alerts).toEqual({ sent: 0, failed: 1 });
    expect(await getTurn(as(actors.parentA), ids.bookA)).toMatchObject({ next: parentA, task: "write" });
  });

  it("replaces the turn each time: one per book", async () => {
    await passTurn(as(actors.parentA), ids.bookA, { next: childA, pageNumber: 1, task: "draw" });
    await passTurn(as(actors.childA), ids.bookA, { next: parentA, pageNumber: 2, task: "write" });
    const rows = await db.select().from(bookTurn).where(eq(bookTurn.bookId, ids.bookA));
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ parentUserId: ids.parentA, childProfileId: null, pagePosition: 1, task: "write" });
  });

  it("refuses someone who isn't on the book, a page that doesn't exist, and bad input", async () => {
    const sibling = { kind: "child", childProfileId: ids.siblingA } as const;
    const otherFamily = { kind: "parent", parentUserId: ids.parentC } as const;
    await expect(passTurn(as(actors.parentA), ids.bookA, { next: sibling, pageNumber: null, task: "any" })).rejects.toEqual(new InvalidInputError("next"));
    await expect(passTurn(as(actors.parentA), ids.bookA, { next: otherFamily, pageNumber: null, task: "any" })).rejects.toEqual(new InvalidInputError("next"));
    await expect(passTurn(as(actors.parentA), ids.bookA, { next: childA, pageNumber: 9, task: "any" })).rejects.toEqual(new InvalidInputError("pageNumber"));
    await expect(passTurn(as(actors.parentA), ids.bookA, { next: childA, pageNumber: null, task: "sing" as "any" })).rejects.toBeInstanceOf(InvalidInputError);
    expect(await db.select().from(bookTurn)).toEqual([]);
  });

  it("refuses a turn the next person can't take: a part their role doesn't cover, or a page they can't change", async () => {
    const sibling = { kind: "child", childProfileId: ids.siblingA } as const;
    const coAuthor = { kind: "parent", parentUserId: ids.parentB } as const;
    await setBookContributor(as(actors.parentA), ids.bookA, sibling, ["illustrator"]);
    try {
      // The sibling only draws: no "write" turn for them, anywhere; drawing or "either" is fine.
      await expect(passTurn(as(actors.parentA), ids.bookA, { next: sibling, pageNumber: null, task: "write" })).rejects.toEqual(new InvalidInputError("task"));
      await passTurn(as(actors.parentA), ids.bookA, { next: sibling, pageNumber: null, task: "draw" });
      await passTurn(as(actors.parentA), ids.bookA, { next: sibling, pageNumber: null, task: "any" });
      const listed = (await listTurnCandidates(as(actors.parentA), ids.bookA)).find((c) => c.person.kind === "child" && c.person.childProfileId === ids.siblingA);
      expect(listed?.does).toBe("draw");
    } finally {
      await setBookContributor(as(actors.parentA), ids.bookA, sibling, []);
    }
    // The invited co-author can't change page 1 (it's child A's), but can their own page 2.
    await expect(passTurn(as(actors.parentA), ids.bookA, { next: coAuthor, pageNumber: 1, task: "write" })).rejects.toEqual(new InvalidInputError("task"));
    await passTurn(as(actors.parentA), ids.bookA, { next: coAuthor, pageNumber: 2, task: "write" });
    expect(await getTurn(as(actors.parentA), ids.bookA)).toMatchObject({ next: coAuthor, pageNumber: 2 });
    // Grown-ups aren't limited by role (SS-87): a co-author on the book as a writer can still get a drawing turn anywhere.
    await passTurn(as(actors.parentA), ids.bookA, { next: coAuthor, pageNumber: null, task: "draw" });
    expect(await getTurn(as(actors.parentA), ids.bookA)).toMatchObject({ next: coAuthor, task: "draw" });
  });

  it("a turn the next person can no longer take stops showing: their role removed after it was passed", async () => {
    const sibling = { kind: "child", childProfileId: ids.siblingA } as const;
    await setBookContributor(as(actors.parentA), ids.bookA, sibling, ["writer"]);
    try {
      await passTurn(as(actors.parentA), ids.bookA, { next: sibling, pageNumber: null, task: "write" });
      expect(await getTurn(as(actors.parentA), ids.bookA)).toMatchObject({ next: sibling });
      // Now they only draw: the writing turn can't be taken.
      await setBookContributor(as(actors.parentA), ids.bookA, sibling, ["illustrator"]);
      expect(await getTurn(as(actors.parentA), ids.bookA)).toBeNull();
      expect(await listFamilyTurns(as(actors.parentA), ids.famA)).toEqual([]);
    } finally {
      await setBookContributor(as(actors.parentA), ids.bookA, sibling, []);
    }
  });

  it("denied: a child not on the book, another family, staff and a missing book", async () => {
    await expectDenied(() => passTurn(as(actors.siblingA), ids.bookA, { next: childA, pageNumber: null, task: "any" }), "not_a_contributor");
    await expectDenied(() => passTurn(as(actors.parentC), ids.bookA, { next: childA, pageNumber: null, task: "any" }), "outside_family");
    await expectDenied(() => passTurn(as(admin), ids.bookA, { next: childA, pageNumber: null, task: "any" }), "staff_not_allowed");
    await expectDenied(() => passTurn(as(actors.parentA), "no-such-book", { next: childA, pageNumber: null, task: "any" }), "not_found");
    expect(sent).toEqual([]);
  });
});

describe("getTurn", () => {
  it("is null while nobody's turn is set", async () => {
    expect(await getTurn(as(actors.parentA), ids.bookA)).toBeNull();
  });

  it("denied: another family, staff and a missing book", async () => {
    await expectDenied(() => getTurn(as(actors.parentC), ids.bookA), "outside_family");
    await expectDenied(() => getTurn(as(admin), ids.bookA), "staff_not_allowed");
    await expectDenied(() => getTurn(as(actors.parentA), "no-such-book"), "not_found");
  });
});

describe("listFamilyTurns", () => {
  it("allowed: the family's parent and children see the turns on the family's books, with the title in the app", async () => {
    await passTurn(as(actors.parentA), ids.bookA, { next: childA, pageNumber: 2, task: "draw" });
    const forParent = await listFamilyTurns(as(actors.parentA), ids.famA);
    expect(forParent.map((t) => [t.bookId, t.title, t.isMine])).toEqual([[ids.bookA, "Synthetic Book A", false]]);
    const forChild = await listFamilyTurns(as(actors.childA), ids.famA);
    expect(forChild.map((t) => [t.bookId, t.isMine])).toEqual([[ids.bookA, true]]);
  });

  it("denied: another family and staff", async () => {
    await expectDenied(() => listFamilyTurns(as(actors.parentC), ids.famA), "outside_family");
    await expectDenied(() => listFamilyTurns(as(admin), ids.famA), "staff_not_allowed");
  });
});

describe("listTurnCandidates", () => {
  it("allowed: everyone on the book and the family's parents, once each, children by nickname and grown-ups by first name", async () => {
    const forChild = await listTurnCandidates(as(actors.childA), ids.bookA);
    const byName = Object.fromEntries(forChild.map((c) => [c.name, c]));
    expect(byName["Kid A"]).toMatchObject({ person: childA, isMe: true, does: "both" });
    expect(forChild.filter((c) => c.person.kind === "parent").every((c) => c.does === "both")).toBe(true);
    expect(byName["Parent"]).toBeDefined(); // "Parent A", "Parent A Two" and "Parent B" are all "Parent"
    expect(forChild.filter((c) => c.person.kind === "parent").map((c) => (c.person.kind === "parent" ? c.person.parentUserId : "")).sort()).toEqual(
      [ids.parentA, ids.parentB, secondParent].sort(),
    );
    expect(JSON.stringify(forChild)).not.toContain("Parent A Two");
    expect(forChild.some((c) => c.person.kind === "child" && c.person.childProfileId === ids.siblingA)).toBe(false);
    const forParent = await listTurnCandidates(as(actors.parentA), ids.bookA);
    expect(forParent.find((c) => c.person.kind === "parent" && c.person.parentUserId === ids.parentA)?.isMe).toBe(true);
  });

  it("denied: another family, staff and a missing book", async () => {
    await expectDenied(() => listTurnCandidates(as(actors.parentC), ids.bookA), "outside_family");
    await expectDenied(() => listTurnCandidates(as(admin), ids.bookA), "staff_not_allowed");
    await expectDenied(() => listTurnCandidates(as(actors.parentA), "no-such-book"), "not_found");
  });
});

// Runs last: revoking co-author consent changes family A for the rest of the file.
describe("after co-author consent is withdrawn", () => {
  it("an invited co-author gets no turn, not even 'anywhere in the book', and their existing turn stops showing", async () => {
    const coAuthor = { kind: "parent", parentUserId: ids.parentB } as const;
    await passTurn(as(actors.parentA), ids.bookA, { next: coAuthor, pageNumber: null, task: "write" });
    expect(await getTurn(as(actors.parentA), ids.bookA)).toMatchObject({ next: coAuthor });
    await revoke(db, ids.famA, "co_authors", ids.parentA);
    expect(await getTurn(as(actors.parentA), ids.bookA)).toBeNull();
    expect(await listFamilyTurns(as(actors.parentA), ids.famA)).toEqual([]);
    sent = [];
    await expect(passTurn(as(actors.parentA), ids.bookA, { next: coAuthor, pageNumber: null, task: "any" }, { email: outbox })).rejects.toEqual(
      new InvalidInputError("task"),
    );
    expect(sent).toEqual([]);
    // And the form doesn't offer them.
    const offered = await listTurnCandidates(as(actors.parentA), ids.bookA);
    expect(offered.some((c) => c.person.kind === "parent" && c.person.parentUserId === ids.parentB)).toBe(false);
    expect(offered.some((c) => c.person.kind === "parent" && c.person.parentUserId === ids.parentA)).toBe(true);
  });
});
