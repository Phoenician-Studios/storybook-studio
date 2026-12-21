import type { Actor } from "@storybook-studio/policy";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { AccessDeniedError, listBookPeople, type AccessContext, type Database } from "../../src/access";
import { auditLog } from "../../src/schema";
import { localD1 } from "./d1";
import { actors, grant, ids, revoke, seed } from "./seed";

// Names for live presence (SS-122), against a local D1: `book.read`, only
// names the reader already sees in the app, and the family's other children
// only for the family itself. Synthetic data only.

let db: Database;
let dispose: () => Promise<void>;
const as = (actor: Actor): AccessContext => ({ db, actor });
const admin: Actor = { kind: "admin", staffId: "staff-1" };

const kidA = { kind: "child", id: ids.childA, name: "Kid A", avatar: "avatar-fox" } as const;
const kidS = { kind: "child", id: ids.siblingA, name: "Kid S", avatar: "avatar-owl" } as const;
// "Parent A" and "Parent B" in the seed: only the first word is shown.
const grownUpA = { kind: "parent", id: ids.parentA, name: "Parent", avatar: null } as const;
const coAuthorB = { kind: "parent", id: ids.parentB, name: "Parent", avatar: null } as const;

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
});

afterAll(async () => {
  await dispose();
});

describe("listBookPeople", () => {
  it("names everyone who may be in the room to the family: nicknames, avatars and first names only", async () => {
    const everyone = [kidA, kidS, grownUpA, coAuthorB];
    expect(await listBookPeople(as(actors.parentA), ids.bookA)).toEqual(everyone);
    expect(await listBookPeople(as(actors.childA), ids.bookA)).toEqual(everyone);
    // A child of the family who isn't on the book may still read it from the family bookshelf.
    expect(await listBookPeople(as(actors.siblingA), ids.bookA)).toEqual(everyone);
  });

  it("names only the book's people to an invited co-author, never a child the book doesn't show", async () => {
    expect(await listBookPeople(as(actors.coAuthorB), ids.bookA)).toEqual([kidA, grownUpA, coAuthorB]);
  });

  it("lists each person once, whatever roles they have (child A writes and draws book A)", async () => {
    const people = await listBookPeople(as(actors.parentA), ids.bookA);
    expect(people.filter((p) => p.kind === "child" && p.id === ids.childA)).toHaveLength(1);
  });

  it("denies other families, staff and missing books", async () => {
    await expectDenied(() => listBookPeople(as(actors.parentC), ids.bookA), "outside_family");
    await expectDenied(() => listBookPeople(as(actors.childB), ids.bookA), "outside_family");
    await expectDenied(() => listBookPeople(as(admin), ids.bookA), "staff_not_allowed");
    await expectDenied(() => listBookPeople(as(actors.parentA), "no-such-book"), "not_found");
  });

  it("denies the family's own child once parental consent is withdrawn", async () => {
    await revoke(db, ids.famA, "vpc", ids.parentA);
    try {
      await expectDenied(() => listBookPeople(as(actors.childA), ids.bookA), "consent_required");
    } finally {
      await grant(db, ids.famA, ["vpc"], ids.parentA);
    }
  });
});
