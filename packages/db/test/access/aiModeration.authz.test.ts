import type { Actor, SystemActor } from "@storybook-studio/policy";
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  AccessDeniedError,
  InvalidInputError,
  recordAiModerationFlag,
  type AccessContext,
  type Database,
  type NewAiModerationFlag,
} from "../../src/access";
import { auditLog, book, childProfile, contributor, family, moderationFlag, page } from "../../src/schema";
import { localD1 } from "./d1";
import { actors, grant, ids, revoke, seed } from "./seed";

// Authorization and behaviour tests for moderation flags on AI output
// (SS-159), against a local D1: who may write one, what the row holds (never
// content), and that rows go with the page, the book and the family.
// Synthetic data only.

let db: Database;
let dispose: () => Promise<void>;
const as = (actor: Actor): AccessContext => ({ db, actor });
const retentionJob: SystemActor = { kind: "system", job: "retention" };
const admin: Actor = { kind: "admin", staffId: "staff-1" };
const at = new Date(Date.UTC(2026, 11, 14, 12, 0, 0));

function flag(pageId: string, overrides: Partial<NewAiModerationFlag> = {}): NewAiModerationFlag {
  return { pageId, feature: "story_coach", category: "personal_info", flaggedAt: at, ...overrides };
}

const rowsFor = (pageId: string) => db.select().from(moderationFlag).where(and(eq(moderationFlag.pageId, pageId), eq(moderationFlag.source, "ai_output")));

beforeAll(async () => {
  ({ db, dispose } = await localD1());
  await seed(db);
  await grant(db, ids.famA, ["ai_features"], ids.parentA);
  await grant(db, ids.famB, ["ai_features"], ids.parentB);
}, 60_000);

afterAll(async () => {
  await dispose();
});

beforeEach(async () => {
  await db.delete(moderationFlag).where(eq(moderationFlag.source, "ai_output"));
});

describe("recordAiModerationFlag: allowed", () => {
  it("records a flag for a child's call: category, feature, page, book, family and time, as an open ai_output flag", async () => {
    await recordAiModerationFlag(as(actors.childA), flag(ids.childPage));
    const rows = await rowsFor(ids.childPage);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      familyId: ids.famA,
      bookId: ids.bookA,
      pageId: ids.childPage,
      assetId: null,
      source: "ai_output",
      category: "personal_info",
      aiFeature: "story_coach",
      status: "open",
      resolvedBy: null,
      resolvedAt: null,
      createdAt: at,
    });
    // No content: no column could hold the output or the child's words (the keep columns, SS-173, hold an ID, a time and a revision number).
    expect(Object.keys(rows[0]!).sort()).toEqual(
      ["aiFeature", "assetId", "bookId", "category", "createdAt", "decidedAt", "decision", "escalatedAt", "escalatedBy", "familyId", "field", "id", "keptForPrintAt", "keptForPrintBy", "keptForPrintRevision", "pageId", "resolvedAt", "resolvedBy", "source", "status"].sort(),
    );
  });

  it("records a parent's and an invited co-author's call under the book's family", async () => {
    await recordAiModerationFlag(as(actors.parentA), flag(ids.childPage, { feature: "word_helper", category: "profanity" }));
    await recordAiModerationFlag(as(actors.coAuthorB), flag(ids.coAuthorPage, { category: "self_harm" }));
    expect(await rowsFor(ids.childPage)).toMatchObject([{ aiFeature: "word_helper", category: "profanity" }]);
    expect(await rowsFor(ids.coAuthorPage)).toMatchObject([{ familyId: ids.famA, bookId: ids.bookA, category: "self_harm" }]);
  });
});

describe("recordAiModerationFlag: denied", () => {
  it("denies a sibling who isn't a contributor, writes nothing, and audits it", async () => {
    await expect(recordAiModerationFlag(as(actors.siblingA), flag(ids.childPage))).rejects.toMatchObject({ reason: "not_a_contributor" });
    expect(await rowsFor(ids.childPage)).toHaveLength(0);
    const audits = await db
      .select()
      .from(auditLog)
      .where(and(eq(auditLog.action, "authz.denied"), eq(auditLog.actorId, ids.siblingA), eq(auditLog.resourceId, ids.childPage)));
    expect(audits.length).toBeGreaterThan(0);
  });

  it("denies another family's child and parent (cross-family)", async () => {
    await expect(recordAiModerationFlag(as(actors.childB), flag(ids.childPage))).rejects.toMatchObject({ reason: "outside_family" });
    await expect(recordAiModerationFlag(as(actors.parentC), flag(ids.childPage))).rejects.toMatchObject({ reason: "outside_family" });
    expect(await rowsFor(ids.childPage)).toHaveLength(0);
  });

  it("denies staff and background jobs", async () => {
    await expect(recordAiModerationFlag(as(admin), flag(ids.childPage))).rejects.toMatchObject({ reason: "staff_not_allowed" });
    await expect(recordAiModerationFlag(as(retentionJob), flag(ids.childPage))).rejects.toBeInstanceOf(AccessDeniedError);
  });

  it("denies a missing page the same way as someone else's", async () => {
    await expect(recordAiModerationFlag(as(actors.childA), flag("no-such-page"))).rejects.toMatchObject({ reason: "not_found" });
  });

  it("denies without ai_features consent or VPC", async () => {
    await revoke(db, ids.famA, "ai_features", ids.parentA);
    try {
      await expect(recordAiModerationFlag(as(actors.childA), flag(ids.childPage))).rejects.toMatchObject({ reason: "consent_required" });
    } finally {
      await grant(db, ids.famA, ["ai_features"], ids.parentA);
    }
    await revoke(db, ids.famA, "vpc", ids.parentA);
    try {
      await expect(recordAiModerationFlag(as(actors.parentA), flag(ids.childPage))).rejects.toMatchObject({ reason: "consent_required" });
    } finally {
      await grant(db, ids.famA, ["vpc"], ids.parentA);
    }
    expect(await rowsFor(ids.childPage)).toHaveLength(0);
  });

  it("rejects malformed input, and any content field, before touching D1", async () => {
    await expect(recordAiModerationFlag(as(actors.childA), flag(""))).rejects.toBeInstanceOf(InvalidInputError);
    await expect(recordAiModerationFlag(as(actors.childA), flag(ids.childPage, { feature: "write_my_book" as never }))).rejects.toBeInstanceOf(InvalidInputError);
    await expect(recordAiModerationFlag(as(actors.childA), flag(ids.childPage, { category: "rude" as never }))).rejects.toBeInstanceOf(InvalidInputError);
    await expect(recordAiModerationFlag(as(actors.childA), flag(ids.childPage, { flaggedAt: new Date("nope") }))).rejects.toBeInstanceOf(InvalidInputError);
    await expect(recordAiModerationFlag(as(actors.childA), { ...flag(ids.childPage), text: "Synthetic output" } as never)).rejects.toBeInstanceOf(
      InvalidInputError,
    );
    expect(await rowsFor(ids.childPage)).toHaveLength(0);
  });
});

describe("recordAiModerationFlag: deletion", () => {
  it("rows go with their page, their book and the family", async () => {
    await db.insert(family).values({ id: "fam-m" });
    await grant(db, "fam-m", ["vpc", "ai_features"], ids.parentA);
    await db.insert(childProfile).values({ id: "kid-m", familyId: "fam-m", nickname: "Kid M", ageBand: "9-12", avatar: "avatar-bear", pinHash: "hash:synthetic" });
    await db.insert(book).values({ id: "book-m", familyId: "fam-m", title: "Synthetic Book M", mode: "kid" });
    await db.insert(contributor).values({ id: "c-m", bookId: "book-m", childProfileId: "kid-m", role: "writer" });
    await db.insert(page).values([
      { id: "p-m0", bookId: "book-m", position: 0, text: "Synthetic", writerContributorId: "c-m" },
      { id: "p-m1", bookId: "book-m", position: 1, text: "Synthetic", writerContributorId: "c-m" },
    ]);
    const kidM: Actor = { kind: "child", childProfileId: "kid-m", familyId: "fam-m", parentUserId: ids.parentA };
    const parentM: Actor = { kind: "parent", parentUserId: "parent-m", familyId: "fam-m", grownUpPinVerified: false };
    await recordAiModerationFlag(as(kidM), flag("p-m0"));
    await recordAiModerationFlag(as(kidM), flag("p-m1"));
    const left = async () => (await db.select({ page: moderationFlag.pageId }).from(moderationFlag).where(eq(moderationFlag.familyId, "fam-m"))).map((r) => r.page).sort();
    expect(await left()).toEqual(["p-m0", "p-m1"]);

    await db.delete(page).where(eq(page.id, "p-m0"));
    expect(await left()).toEqual(["p-m1"]);
    await db.delete(book).where(eq(book.id, "book-m"));
    expect(await left()).toEqual([]);

    await db.insert(book).values({ id: "book-m2", familyId: "fam-m", title: "Synthetic Book M2", mode: "parent" });
    await db.insert(page).values({ id: "p-m2", bookId: "book-m2", position: 0, text: "Synthetic" });
    await recordAiModerationFlag(as(parentM), flag("p-m2"));
    expect(await left()).toEqual(["p-m2"]);
    await db.delete(family).where(eq(family.id, "fam-m"));
    expect(await left()).toEqual([]);
  });
});
