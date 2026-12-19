import type { Actor, SystemActor } from "@storybook-studio/policy";
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  AccessDeniedError,
  InvalidInputError,
  recordAiUse,
  recordWordHelperAccepted,
  wordHelperAcceptWindowMs,
  wordHelperSuggestionsPerCall,
  type AccessContext,
  type Database,
  type NewAiUse,
} from "../../src/access";
import { aiUseLog, auditLog, book, childProfile, contributor, family, page } from "../../src/schema";
import { localD1 } from "./d1";
import { actors, grant, ids, revoke, seed } from "./seed";

// Authorization and behaviour tests for the per-book AI-use log (SS-82),
// against a local D1: who may write a row, what the row holds (never
// content), and that the rows go with the page, the child, the book and the
// family. Synthetic data only.

let db: Database;
let dispose: () => Promise<void>;
const as = (actor: Actor): AccessContext => ({ db, actor });
const retentionJob: SystemActor = { kind: "system", job: "retention" };
const admin: Actor = { kind: "admin", staffId: "staff-1" };
const at = new Date(Date.UTC(2026, 11, 14, 12, 0, 0));

function use(pageId: string, overrides: Partial<NewAiUse> = {}): NewAiUse {
  return { pageId, feature: "story_coach", provider: "anthropic", model: "synthetic-model-1", occurredAt: at, ...overrides };
}

const rowsFor = (pageId: string) => db.select().from(aiUseLog).where(eq(aiUseLog.pageId, pageId));

beforeAll(async () => {
  ({ db, dispose } = await localD1());
  await seed(db);
  await grant(db, ids.famA, ["ai_features"], ids.parentA);
  await grant(db, ids.famB, ["ai_features"], ids.parentB);
});

afterAll(async () => {
  await dispose();
});

beforeEach(async () => {
  await db.delete(aiUseLog);
});

describe("recordAiUse: allowed", () => {
  it("logs a child's call on their own page: feature, page, model, time, and which child", async () => {
    await recordAiUse(as(actors.childA), use(ids.childPage));
    const rows = await rowsFor(ids.childPage);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      familyId: ids.famA,
      bookId: ids.bookA,
      pageId: ids.childPage,
      actorType: "child",
      childProfileId: ids.childA,
      feature: "story_coach",
      provider: "anthropic",
      model: "synthetic-model-1",
      occurredAt: at,
    });
    // No content: the row has no column that could hold the child's words or the output.
    expect(Object.keys(rows[0]!).sort()).toEqual(
      ["actorType", "bookId", "childProfileId", "familyId", "feature", "id", "model", "occurredAt", "pageId", "provider"].sort(),
    );
    expect(JSON.stringify(rows)).not.toContain("Synthetic child text");
  });

  it("logs a parent's call on the child's page as a grown-up's", async () => {
    await recordAiUse(as(actors.parentA), use(ids.childPage, { feature: "magic_polish", model: "synthetic-image-model" }));
    expect(await rowsFor(ids.childPage)).toMatchObject([{ actorType: "parent", childProfileId: null, feature: "magic_polish" }]);
  });

  it("logs an invited co-author's call under the book's family", async () => {
    await recordAiUse(as(actors.coAuthorB), use(ids.coAuthorPage));
    expect(await rowsFor(ids.coAuthorPage)).toMatchObject([{ familyId: ids.famA, bookId: ids.bookA, actorType: "parent" }]);
  });
});

describe("recordAiUse: denied", () => {
  it("denies a sibling who isn't a contributor, writes nothing, and audits it", async () => {
    await expect(recordAiUse(as(actors.siblingA), use(ids.childPage))).rejects.toMatchObject({ reason: "not_a_contributor" });
    expect(await rowsFor(ids.childPage)).toHaveLength(0);
    const audits = await db
      .select()
      .from(auditLog)
      .where(and(eq(auditLog.action, "authz.denied"), eq(auditLog.actorId, ids.siblingA), eq(auditLog.resourceId, ids.childPage)));
    expect(audits.length).toBeGreaterThan(0);
  });

  it("denies another family's child and parent (cross-family)", async () => {
    await expect(recordAiUse(as(actors.childB), use(ids.childPage))).rejects.toMatchObject({ reason: "outside_family" });
    await expect(recordAiUse(as(actors.parentC), use(ids.childPage))).rejects.toMatchObject({ reason: "outside_family" });
    expect(await rowsFor(ids.childPage)).toHaveLength(0);
  });

  it("denies staff and background jobs", async () => {
    await expect(recordAiUse(as(admin), use(ids.childPage))).rejects.toMatchObject({ reason: "staff_not_allowed" });
    await expect(recordAiUse(as(retentionJob), use(ids.childPage))).rejects.toBeInstanceOf(AccessDeniedError);
  });

  it("refuses parent writing help (SS-80) logged for a child, and writes nothing; a parent's is logged", async () => {
    const before = (await db.select().from(aiUseLog)).length;
    await expect(recordAiUse(as(actors.childA), use(ids.childPage, { feature: "parent_writing_help" }))).rejects.toBeInstanceOf(InvalidInputError);
    expect(await db.select().from(aiUseLog)).toHaveLength(before);
    await recordAiUse(as(actors.parentA), use(ids.childPage, { feature: "parent_writing_help" }));
    expect(await db.select().from(aiUseLog)).toHaveLength(before + 1);
  });

  it("denies a missing page the same way as someone else's", async () => {
    await expect(recordAiUse(as(actors.childA), use("no-such-page"))).rejects.toMatchObject({ reason: "not_found" });
  });

  it("denies once the family withdraws ai_features consent, and without VPC", async () => {
    await revoke(db, ids.famA, "ai_features", ids.parentA);
    try {
      await expect(recordAiUse(as(actors.childA), use(ids.childPage))).rejects.toMatchObject({ reason: "consent_required" });
    } finally {
      await grant(db, ids.famA, ["ai_features"], ids.parentA);
    }
    await revoke(db, ids.famA, "vpc", ids.parentA);
    try {
      await expect(recordAiUse(as(actors.parentA), use(ids.childPage))).rejects.toMatchObject({ reason: "consent_required" });
    } finally {
      await grant(db, ids.famA, ["vpc"], ids.parentA);
    }
    expect(await rowsFor(ids.childPage)).toHaveLength(0);
  });

  it("rejects malformed input before touching D1", async () => {
    await expect(recordAiUse(as(actors.childA), use(""))).rejects.toBeInstanceOf(InvalidInputError);
    await expect(recordAiUse(as(actors.childA), use(ids.childPage, { feature: "write_my_book" as never }))).rejects.toBeInstanceOf(InvalidInputError);
    await expect(recordAiUse(as(actors.childA), use(ids.childPage, { model: "bad model with spaces" }))).rejects.toBeInstanceOf(InvalidInputError);
    await expect(recordAiUse(as(actors.childA), use(ids.childPage, { occurredAt: new Date("nope") }))).rejects.toBeInstanceOf(InvalidInputError);
    await expect(recordAiUse(as(actors.childA), { ...use(ids.childPage), text: "Synthetic" } as never)).rejects.toBeInstanceOf(InvalidInputError);
    expect(await rowsFor(ids.childPage)).toHaveLength(0);
  });
});

describe("recordAiUse: deletion (retention row ai_use_log)", () => {
  it("rows go with their page, with the child who made the call, with the book and with the family", async () => {
    // A family of its own, so deleting it doesn't disturb the shared seed.
    await db.insert(family).values({ id: "fam-u" });
    await grant(db, "fam-u", ["vpc", "ai_features"], ids.parentA);
    await db.insert(childProfile).values({ id: "kid-u", familyId: "fam-u", nickname: "Kid U", ageBand: "9-12", avatar: "avatar-bear", pinHash: "hash:synthetic" });
    await db.insert(book).values({ id: "book-u", familyId: "fam-u", title: "Synthetic Book U", mode: "kid" });
    await db.insert(contributor).values({ id: "c-u", bookId: "book-u", childProfileId: "kid-u", role: "writer" });
    await db.insert(page).values([
      { id: "p-u0", bookId: "book-u", position: 0, text: "Synthetic", writerContributorId: "c-u" },
      { id: "p-u1", bookId: "book-u", position: 1, text: "Synthetic", writerContributorId: "c-u" },
      { id: "p-u2", bookId: "book-u", position: 2, text: "Synthetic", writerContributorId: "c-u" },
    ]);
    const kidU: Actor = { kind: "child", childProfileId: "kid-u", familyId: "fam-u", parentUserId: ids.parentA };
    const parentU: Actor = { kind: "parent", parentUserId: "parent-u", familyId: "fam-u", grownUpPinVerified: false };
    await recordAiUse(as(kidU), use("p-u0"));
    await recordAiUse(as(kidU), use("p-u1"));
    await recordAiUse(as(parentU), use("p-u2"));
    const left = async () => (await db.select({ page: aiUseLog.pageId }).from(aiUseLog).where(eq(aiUseLog.familyId, "fam-u"))).map((r) => r.page).sort();
    expect(await left()).toEqual(["p-u0", "p-u1", "p-u2"]);

    await db.delete(page).where(eq(page.id, "p-u0"));
    expect(await left()).toEqual(["p-u1", "p-u2"]);
    await db.delete(childProfile).where(eq(childProfile.id, "kid-u"));
    expect(await left()).toEqual(["p-u2"]);
    await db.delete(book).where(eq(book.id, "book-u"));
    expect(await left()).toEqual([]);

    await db.insert(book).values({ id: "book-u2", familyId: "fam-u", title: "Synthetic Book U2", mode: "parent" });
    await db.insert(page).values({ id: "p-u3", bookId: "book-u2", position: 0, text: "Synthetic" });
    await recordAiUse(as(parentU), use("p-u3"));
    expect(await left()).toEqual(["p-u3"]);
    await db.delete(family).where(eq(family.id, "fam-u"));
    expect(await left()).toEqual([]);
  });
});

describe("recordWordHelperAccepted (SS-78): an accepted suggestion in the per-book AI-use log", () => {
  const callAt = new Date(at.getTime() - 60_000);
  const helperCall = (overrides: Partial<NewAiUse> = {}) => use(ids.childPage, { feature: "word_helper", model: "synthetic-word-model", occurredAt: callAt, ...overrides });
  const acceptedRows = async (pageId: string) => (await rowsFor(pageId)).filter((r) => r.feature === "word_helper_accepted");

  it("logs the child's tap after their own word helper call: feature, page, the call's provider and model, time, which child; never words", async () => {
    await recordAiUse(as(actors.childA), helperCall());
    await recordWordHelperAccepted(as(actors.childA), { pageId: ids.childPage, occurredAt: at });
    const rows = await acceptedRows(ids.childPage);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      familyId: ids.famA,
      bookId: ids.bookA,
      pageId: ids.childPage,
      actorType: "child",
      childProfileId: ids.childA,
      feature: "word_helper_accepted",
      provider: "anthropic",
      model: "synthetic-word-model",
      occurredAt: at,
    });
    expect(JSON.stringify(rows)).not.toContain("Synthetic child text");
  });

  it("logs a parent's tap after the parent's call, and an invited co-author's on their own page", async () => {
    await recordAiUse(as(actors.parentA), helperCall());
    await recordWordHelperAccepted(as(actors.parentA), { pageId: ids.childPage, occurredAt: at });
    expect(await acceptedRows(ids.childPage)).toMatchObject([{ actorType: "parent", childProfileId: null }]);
    await recordAiUse(as(actors.coAuthorB), helperCall({ pageId: ids.coAuthorPage }));
    await recordWordHelperAccepted(as(actors.coAuthorB), { pageId: ids.coAuthorPage, occurredAt: at });
    expect(await acceptedRows(ids.coAuthorPage)).toMatchObject([{ familyId: ids.famA, actorType: "parent" }]);
  });

  it("refuses a tap with no suggestion behind it: no call, another helper's call, someone else's call, another page's, or one too old", async () => {
    const refuse = () => expect(recordWordHelperAccepted(as(actors.childA), { pageId: ids.childPage, occurredAt: at })).rejects.toMatchObject({ name: "InvalidInputError", field: "suggestion" });
    await refuse();
    await recordAiUse(as(actors.childA), use(ids.childPage, { feature: "story_coach", occurredAt: callAt }));
    await refuse();
    await recordAiUse(as(actors.parentA), helperCall());
    await refuse();
    await recordAiUse(as(actors.coAuthorB), helperCall({ pageId: ids.coAuthorPage }));
    await refuse();
    await recordAiUse(as(actors.childA), helperCall({ occurredAt: new Date(at.getTime() - wordHelperAcceptWindowMs - 1000) }));
    await refuse();
    // A call "after" the tap doesn't count either.
    await recordAiUse(as(actors.childA), helperCall({ occurredAt: new Date(at.getTime() + 1000) }));
    await refuse();
    expect(await acceptedRows(ids.childPage)).toHaveLength(0);
  });

  it("logs no more taps than the calls could have offered", async () => {
    await recordAiUse(as(actors.childA), helperCall());
    for (let i = 0; i < wordHelperSuggestionsPerCall; i++) await recordWordHelperAccepted(as(actors.childA), { pageId: ids.childPage, occurredAt: at });
    await expect(recordWordHelperAccepted(as(actors.childA), { pageId: ids.childPage, occurredAt: at })).rejects.toBeInstanceOf(InvalidInputError);
    expect(await acceptedRows(ids.childPage)).toHaveLength(wordHelperSuggestionsPerCall);
    await recordAiUse(as(actors.childA), helperCall());
    await recordWordHelperAccepted(as(actors.childA), { pageId: ids.childPage, occurredAt: at });
    expect(await acceptedRows(ids.childPage)).toHaveLength(wordHelperSuggestionsPerCall + 1);
  });

  it("recordAiUse can't write an accepted row: only this function can, after its checks", async () => {
    await expect(recordAiUse(as(actors.childA), use(ids.childPage, { feature: "word_helper_accepted" }))).rejects.toBeInstanceOf(InvalidInputError);
    expect(await rowsFor(ids.childPage)).toHaveLength(0);
  });

  it("denies a sibling, another family (cross-family), staff, a staff view and jobs, and writes nothing", async () => {
    await recordAiUse(as(actors.childA), helperCall());
    await recordAiUse(as(actors.parentA), helperCall());
    const input = { pageId: ids.childPage, occurredAt: at };
    await expect(recordWordHelperAccepted(as(actors.siblingA), input)).rejects.toMatchObject({ reason: "not_a_contributor" });
    await expect(recordWordHelperAccepted(as(actors.childB), input)).rejects.toMatchObject({ reason: "outside_family" });
    await expect(recordWordHelperAccepted(as(actors.parentC), input)).rejects.toMatchObject({ reason: "outside_family" });
    await expect(recordWordHelperAccepted(as(admin), input)).rejects.toMatchObject({ reason: "staff_not_allowed" });
    await expect(recordWordHelperAccepted(as(retentionJob), input)).rejects.toBeInstanceOf(AccessDeniedError);
    // SS-190: staff viewing the app as the child or the parent can look, never act.
    const viewing = { staffId: "staff-1", viewId: "view-1" };
    await expect(recordWordHelperAccepted(as({ ...actors.childA, staffView: viewing }), input)).rejects.toMatchObject({ reason: "view_only" });
    await expect(recordWordHelperAccepted(as({ ...actors.parentA, staffView: viewing }), input)).rejects.toMatchObject({ reason: "view_only" });
    await expect(recordWordHelperAccepted(as(actors.childA), { pageId: "no-such-page", occurredAt: at })).rejects.toMatchObject({ reason: "not_found" });
    expect(await acceptedRows(ids.childPage)).toHaveLength(0);
  });

  it("denies once the family withdraws ai_features consent, and without VPC", async () => {
    await recordAiUse(as(actors.childA), helperCall());
    await revoke(db, ids.famA, "ai_features", ids.parentA);
    try {
      await expect(recordWordHelperAccepted(as(actors.childA), { pageId: ids.childPage, occurredAt: at })).rejects.toMatchObject({ reason: "consent_required" });
    } finally {
      await grant(db, ids.famA, ["ai_features"], ids.parentA);
    }
    await revoke(db, ids.famA, "vpc", ids.parentA);
    try {
      await expect(recordWordHelperAccepted(as(actors.childA), { pageId: ids.childPage, occurredAt: at })).rejects.toMatchObject({ reason: "consent_required" });
    } finally {
      await grant(db, ids.famA, ["vpc"], ids.parentA);
    }
    expect(await acceptedRows(ids.childPage)).toHaveLength(0);
  });

  it("rejects malformed input before touching D1", async () => {
    await expect(recordWordHelperAccepted(as(actors.childA), { pageId: "", occurredAt: at })).rejects.toBeInstanceOf(InvalidInputError);
    await expect(recordWordHelperAccepted(as(actors.childA), { pageId: ids.childPage, occurredAt: new Date("nope") })).rejects.toBeInstanceOf(InvalidInputError);
    await expect(recordWordHelperAccepted(as(actors.childA), { pageId: ids.childPage, occurredAt: at, word: "Synthetic" } as never)).rejects.toBeInstanceOf(InvalidInputError);
  });
});
