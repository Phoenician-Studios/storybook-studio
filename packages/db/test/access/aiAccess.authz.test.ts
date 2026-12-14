import type { Actor, SystemActor } from "@storybook-studio/policy";
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { AccessDeniedError, getAiLevelForPage, InvalidInputError, type AccessContext, type Database } from "../../src/access";
import { auditLog, book, childProfile, contributor, page } from "../../src/schema";
import { localD1 } from "./d1";
import { actors, grant, ids, revoke, seed } from "./seed";

// Authorization and behaviour tests for the per-child AI level read path
// (SS-36), against a local D1. Synthetic data only.

let db: Database;
let dispose: () => Promise<void>;
const as = (actor: Actor): AccessContext => ({ db, actor });
const retentionJob: SystemActor = { kind: "system", job: "retention" };
const admin: Actor = { kind: "admin", staffId: "staff-1" };

async function setLevel(childId: string, level: "off" | "light" | "full") {
  await db.update(childProfile).set({ aiLevel: level }).where(eq(childProfile.id, childId));
}

beforeAll(async () => {
  ({ db, dispose } = await localD1());
  await seed(db);
  await grant(db, ids.famA, ["ai_features"], ids.parentA);
  await grant(db, ids.famB, ["ai_features"], ids.parentB);
  // A page the parent wrote alone, on a parent-mode book.
  await db.insert(contributor).values({ id: "contrib-parent-a", bookId: ids.bookA2, parentUserId: ids.parentA, role: "writer" });
  await db.insert(page).values({ id: "page-parent", bookId: ids.bookA2, position: 0, text: "Synthetic parent text", writerContributorId: "contrib-parent-a" });
}, 60_000);

afterAll(async () => {
  await dispose();
});

beforeEach(async () => {
  await setLevel(ids.childA, "light");
  await setLevel(ids.siblingA, "full");
});

describe("getAiLevelForPage: allowed", () => {
  it("gives a child their own level on their own page", async () => {
    expect(await getAiLevelForPage(as(actors.childA), { pageId: ids.childPage })).toMatchObject({ aiLevel: "light" });
    await setLevel(ids.childA, "full");
    expect(await getAiLevelForPage(as(actors.childA), { pageId: ids.childPage })).toMatchObject({ aiLevel: "full" });
  });

  it("gives Off when the parent set the child to Off", async () => {
    await setLevel(ids.childA, "off");
    expect(await getAiLevelForPage(as(actors.childA), { pageId: ids.childPage })).toMatchObject({ aiLevel: "off" });
  });

  it("holds a parent on a child's page to that child's level", async () => {
    expect(await getAiLevelForPage(as(actors.parentA), { pageId: ids.childPage })).toMatchObject({ aiLevel: "light" });
    await setLevel(ids.childA, "off");
    expect(await getAiLevelForPage(as(actors.parentA), { pageId: ids.childPage })).toMatchObject({ aiLevel: "off" });
  });

  it("gives Full on a parent-mode book with no child in it, and returns the scope from D1", async () => {
    expect(await getAiLevelForPage(as(actors.parentA), { pageId: "page-parent" })).toEqual({
      aiLevel: "full",
      scope: { familyId: ids.famA, bookId: ids.bookA2, childProfileId: null },
    });
  });

  it("returns the acting child in the scope", async () => {
    expect(await getAiLevelForPage(as(actors.childA), { pageId: ids.childPage })).toEqual({
      aiLevel: "light",
      scope: { familyId: ids.famA, bookId: ids.bookA, childProfileId: ids.childA },
    });
  });

  it("holds an invited co-author on their own page to the level of the book's child (SS-82), in the owning family", async () => {
    expect(await getAiLevelForPage(as(actors.coAuthorB), { pageId: ids.coAuthorPage })).toEqual({
      aiLevel: "light",
      scope: { familyId: ids.famA, bookId: ids.bookA, childProfileId: null },
    });
    await setLevel(ids.childA, "off");
    expect(await getAiLevelForPage(as(actors.coAuthorB), { pageId: ids.coAuthorPage })).toMatchObject({ aiLevel: "off" });
  });

  it("holds a parent on a page nobody is credited on to the level of the book's children (SS-82)", async () => {
    await db.insert(page).values({ id: "page-blank", bookId: ids.bookA, position: 7, text: "" });
    try {
      expect(await getAiLevelForPage(as(actors.parentA), { pageId: "page-blank" })).toMatchObject({ aiLevel: "light" });
      await setLevel(ids.childA, "off");
      expect(await getAiLevelForPage(as(actors.parentA), { pageId: "page-blank" })).toMatchObject({ aiLevel: "off" });
    } finally {
      await db.delete(page).where(eq(page.id, "page-blank"));
    }
  });

  it("counts every child contributor on the book, not only the page's credits (SS-82)", async () => {
    // The sibling joins book A as a contributor without being credited on the child's page.
    await db.insert(contributor).values({ id: "contrib-sibling-a2", bookId: ids.bookA, childProfileId: ids.siblingA, role: "illustrator" });
    try {
      await setLevel(ids.childA, "full");
      await setLevel(ids.siblingA, "light");
      expect(await getAiLevelForPage(as(actors.childA), { pageId: ids.childPage })).toMatchObject({ aiLevel: "light" });
      expect(await getAiLevelForPage(as(actors.parentA), { pageId: ids.childPage })).toMatchObject({ aiLevel: "light" });
    } finally {
      await db.delete(contributor).where(eq(contributor.id, "contrib-sibling-a2"));
    }
  });

  it("takes the lowest level when the acting child isn't the credited child", async () => {
    // The sibling joins book A as an illustrator of the child's page.
    await db.insert(contributor).values({ id: "contrib-sibling-a", bookId: ids.bookA, childProfileId: ids.siblingA, role: "illustrator" });
    await db.update(page).set({ illustratorContributorId: "contrib-sibling-a" }).where(eq(page.id, ids.childPage));
    try {
      expect(await getAiLevelForPage(as(actors.siblingA), { pageId: ids.childPage })).toMatchObject({ aiLevel: "light" });
      await setLevel(ids.childA, "full");
      await setLevel(ids.siblingA, "off");
      expect(await getAiLevelForPage(as(actors.childA), { pageId: ids.childPage })).toMatchObject({ aiLevel: "off" });
    } finally {
      await db.update(page).set({ illustratorContributorId: null }).where(eq(page.id, ids.childPage));
      await db.delete(contributor).where(eq(contributor.id, "contrib-sibling-a"));
    }
  });
});

describe("getAiLevelForPage: denied", () => {
  it("denies a sibling who isn't a contributor, and audits it", async () => {
    await expect(getAiLevelForPage(as(actors.siblingA), { pageId: ids.childPage })).rejects.toMatchObject({ reason: "not_a_contributor" });
    const rows = await db
      .select()
      .from(auditLog)
      .where(and(eq(auditLog.action, "authz.denied"), eq(auditLog.actorId, ids.siblingA), eq(auditLog.resourceId, ids.childPage)));
    expect(rows.length).toBeGreaterThan(0);
    expect(JSON.stringify(rows.map((r) => r.metadata))).not.toContain("Synthetic");
  });

  it("denies another family's child and parent (cross-family)", async () => {
    await expect(getAiLevelForPage(as(actors.childB), { pageId: ids.childPage })).rejects.toMatchObject({ reason: "outside_family" });
    await expect(getAiLevelForPage(as(actors.parentC), { pageId: ids.childPage })).rejects.toMatchObject({ reason: "outside_family" });
  });

  it("denies a co-author on a page credited to a child", async () => {
    await expect(getAiLevelForPage(as(actors.coAuthorB), { pageId: ids.childPage })).rejects.toMatchObject({ reason: "co_author_not_allowed" });
  });

  it("denies staff and background jobs", async () => {
    await expect(getAiLevelForPage(as(admin), { pageId: ids.childPage })).rejects.toMatchObject({ reason: "staff_not_allowed" });
    await expect(getAiLevelForPage(as(retentionJob), { pageId: ids.childPage })).rejects.toBeInstanceOf(AccessDeniedError);
  });

  it("denies a missing page the same way as someone else's", async () => {
    await expect(getAiLevelForPage(as(actors.childA), { pageId: "no-such-page" })).rejects.toMatchObject({ reason: "not_found" });
  });

  it("denies everyone once the family withdraws ai_features consent", async () => {
    await revoke(db, ids.famA, "ai_features", ids.parentA);
    try {
      await expect(getAiLevelForPage(as(actors.childA), { pageId: ids.childPage })).rejects.toMatchObject({ reason: "consent_required" });
      await expect(getAiLevelForPage(as(actors.parentA), { pageId: "page-parent" })).rejects.toMatchObject({ reason: "consent_required" });
    } finally {
      await grant(db, ids.famA, ["ai_features"], ids.parentA);
    }
  });

  it("denies without VPC, even with ai_features", async () => {
    await revoke(db, ids.famA, "vpc", ids.parentA);
    try {
      await expect(getAiLevelForPage(as(actors.parentA), { pageId: ids.childPage })).rejects.toMatchObject({ reason: "consent_required" });
    } finally {
      await grant(db, ids.famA, ["vpc"], ids.parentA);
    }
  });

  it("rejects malformed input before touching D1", async () => {
    await expect(getAiLevelForPage(as(actors.childA), { pageId: "" })).rejects.toBeInstanceOf(InvalidInputError);
    await expect(getAiLevelForPage(as(actors.childA), { pageId: "x".repeat(65) })).rejects.toBeInstanceOf(InvalidInputError);
    await expect(getAiLevelForPage(as(actors.childA), { pageId: ids.childPage, childProfileId: ids.siblingA } as never)).rejects.toBeInstanceOf(InvalidInputError);
  });
});

describe("getAiLevelForPage: the safest outcome wins", () => {
  it("counts a credited child that is no longer in the family as Off", async () => {
    // A page on book A credited to a contributor row whose child is in another family (a data error).
    await db.insert(book).values({ id: "book-a3", familyId: ids.famA, title: "Synthetic Book A3", mode: "kid" });
    await db.insert(contributor).values({ id: "contrib-child-b-on-a", bookId: "book-a3", childProfileId: ids.childB, role: "writer" });
    await db.insert(page).values({ id: "page-odd", bookId: "book-a3", position: 0, text: "Synthetic", writerContributorId: "contrib-child-b-on-a" });
    expect(await getAiLevelForPage(as(actors.parentA), { pageId: "page-odd" })).toMatchObject({ aiLevel: "off" });
  });
});
