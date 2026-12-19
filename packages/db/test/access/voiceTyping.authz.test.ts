import type { Actor, SystemActor } from "@storybook-studio/policy";
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  AccessDeniedError,
  authorizeDictation,
  consumeDictationQuota,
  getPageAbilities,
  purgeExpiredAiQuota,
  getScribeOptions,
  InvalidInputError,
  recordDictation,
  updatePageText,
  voiceQuotaLimits,
  type AccessContext,
  type Database,
  type NewDictation,
} from "../../src/access";
import { aiQuotaWindow, aiUseLog, auditLog, book, contributor, page, voiceQuotaWindow } from "../../src/schema";
import { localD1 } from "./d1";
import { actors, grant, ids, revoke, seed } from "./seed";

// Voice typing and scribe mode (SS-72), against a local D1: who may dictate
// (page.dictate: VPC and the voice_input toggle), the per-book log of
// speech-model use (never content, never an AI credit), and scribe mode's
// credit (the child's, never the parent's; credits still can't be edited).
// Synthetic data only: no audio is involved at this layer.

let db: Database;
let dispose: () => Promise<void>;
const as = (actor: Actor): AccessContext => ({ db, actor });
const retentionJob: SystemActor = { kind: "system", job: "retention" };
const admin: Actor = { kind: "admin", staffId: "staff-1" };
const at = new Date(Date.UTC(2026, 11, 19, 12, 0, 0));
const emptyPage = "page-scribe-empty";
const parentModePage = "page-parent-mode";

function dictation(pageId: string, overrides: Partial<NewDictation> = {}): NewDictation {
  return { pageId, provider: "azure-speech", model: "synthetic-speech-model", occurredAt: at, ...overrides };
}

const logFor = (pageId: string) => db.select().from(aiUseLog).where(eq(aiUseLog.pageId, pageId));

async function withRevoked(purpose: "voice_input" | "vpc", run: () => Promise<void>) {
  await revoke(db, ids.famA, purpose, ids.parentA);
  try {
    await run();
  } finally {
    await grant(db, ids.famA, [purpose], ids.parentA);
  }
}

beforeAll(async () => {
  ({ db, dispose } = await localD1());
  await seed(db);
  await grant(db, ids.famA, ["voice_input"], ids.parentA);
  await grant(db, ids.famB, ["voice_input"], ids.parentB);
  await db.insert(page).values([
    { id: emptyPage, bookId: ids.bookA, position: 5, text: "" },
    { id: parentModePage, bookId: ids.bookA2, position: 0, text: "" },
  ]);
  await db.insert(contributor).values({ id: "contrib-child-a-on-a2", bookId: ids.bookA2, childProfileId: ids.childA, role: "writer" });
});

afterAll(async () => {
  await dispose();
});

beforeEach(async () => {
  await db.delete(aiUseLog);
  await db.update(page).set({ text: "", writerContributorId: null }).where(eq(page.id, emptyPage));
});

describe("authorizeDictation", () => {
  it("allows the page's writer, the family's parent and an invited co-author on their own page", async () => {
    await expect(authorizeDictation(as(actors.childA), ids.childPage)).resolves.toEqual({ familyId: ids.famA, bookId: ids.bookA });
    await expect(authorizeDictation(as(actors.parentA), ids.childPage)).resolves.toEqual({ familyId: ids.famA, bookId: ids.bookA });
    await expect(authorizeDictation(as(actors.coAuthorB), ids.coAuthorPage)).resolves.toEqual({ familyId: ids.famA, bookId: ids.bookA });
  });

  it("denies a child not on the book, and audits it", async () => {
    await expect(authorizeDictation(as(actors.siblingA), ids.childPage)).rejects.toMatchObject({ reason: "not_a_contributor" });
    const audits = await db
      .select()
      .from(auditLog)
      .where(and(eq(auditLog.action, "authz.denied"), eq(auditLog.actorId, ids.siblingA), eq(auditLog.resourceId, ids.childPage)));
    expect(audits.length).toBeGreaterThan(0);
  });

  it("denies another family's child and parent (cross-family), staff and jobs", async () => {
    await expect(authorizeDictation(as(actors.childB), ids.childPage)).rejects.toMatchObject({ reason: "outside_family" });
    await expect(authorizeDictation(as(actors.parentC), ids.childPage)).rejects.toMatchObject({ reason: "outside_family" });
    await expect(authorizeDictation(as(admin), ids.childPage)).rejects.toMatchObject({ reason: "staff_not_allowed" });
    await expect(authorizeDictation(as(retentionJob), ids.childPage)).rejects.toBeInstanceOf(AccessDeniedError);
  });

  it("denies a missing page like someone else's", async () => {
    await expect(authorizeDictation(as(actors.childA), "no-such-page")).rejects.toMatchObject({ reason: "not_found" });
  });

  it("denies while the voice typing toggle is off, and without VPC, for children and the parent alike", async () => {
    await withRevoked("voice_input", async () => {
      await expect(authorizeDictation(as(actors.childA), ids.childPage)).rejects.toMatchObject({ reason: "consent_required" });
      await expect(authorizeDictation(as(actors.parentA), ids.childPage)).rejects.toMatchObject({ reason: "consent_required" });
    });
    await withRevoked("vpc", async () => {
      await expect(authorizeDictation(as(actors.parentA), ids.childPage)).rejects.toMatchObject({ reason: "consent_required" });
    });
  });

  it("is what the editor's `dictate` ability reports", async () => {
    expect((await getPageAbilities(as(actors.childA), ids.childPage)).dictate).toBe(true);
    expect((await getPageAbilities(as(actors.siblingA), ids.childPage)).dictate).toBe(false);
    await withRevoked("voice_input", async () => {
      expect((await getPageAbilities(as(actors.childA), ids.childPage)).dictate).toBe(false);
    });
  });
});

describe("recordDictation", () => {
  it("logs a child's dictation: feature, page, provider, model, time and which child; never content", async () => {
    await recordDictation(as(actors.childA), dictation(ids.childPage));
    const rows = await logFor(ids.childPage);
    expect(rows).toMatchObject([
      { familyId: ids.famA, bookId: ids.bookA, actorType: "child", childProfileId: ids.childA, feature: "voice_to_text", provider: "azure-speech", model: "synthetic-speech-model", occurredAt: at },
    ]);
    expect(Object.keys(rows[0]!).sort()).toEqual(
      ["actorType", "bookId", "childProfileId", "familyId", "feature", "id", "model", "occurredAt", "pageId", "provider"].sort(),
    );
  });

  it("logs a parent's dictation as a grown-up's", async () => {
    await recordDictation(as(actors.parentA), dictation(ids.childPage));
    expect(await logFor(ids.childPage)).toMatchObject([{ actorType: "parent", childProfileId: null, feature: "voice_to_text" }]);
  });

  it("never turns on the AI credit or sends an approved book back to review", async () => {
    const [before] = await db.select({ revision: book.contentRevision }).from(book).where(eq(book.id, ids.bookA));
    await recordDictation(as(actors.childA), dictation(ids.childPage));
    const [after] = await db.select({ revision: book.contentRevision }).from(book).where(eq(book.id, ids.bookA));
    expect(after?.revision).toBe(before?.revision);
  });

  it("denies a sibling, another family, staff and jobs, and writes nothing", async () => {
    await expect(recordDictation(as(actors.siblingA), dictation(ids.childPage))).rejects.toMatchObject({ reason: "not_a_contributor" });
    await expect(recordDictation(as(actors.childB), dictation(ids.childPage))).rejects.toMatchObject({ reason: "outside_family" });
    await expect(recordDictation(as(actors.parentC), dictation(ids.childPage))).rejects.toMatchObject({ reason: "outside_family" });
    await expect(recordDictation(as(admin), dictation(ids.childPage))).rejects.toMatchObject({ reason: "staff_not_allowed" });
    await expect(recordDictation(as(retentionJob), dictation(ids.childPage))).rejects.toBeInstanceOf(AccessDeniedError);
    expect(await logFor(ids.childPage)).toHaveLength(0);
  });

  it("denies once voice typing consent is withdrawn, and writes nothing", async () => {
    await withRevoked("voice_input", async () => {
      await expect(recordDictation(as(actors.childA), dictation(ids.childPage))).rejects.toMatchObject({ reason: "consent_required" });
    });
    expect(await logFor(ids.childPage)).toHaveLength(0);
  });

  it("refuses malformed input before touching D1", async () => {
    await expect(recordDictation(as(actors.childA), dictation(ids.childPage, { provider: "Azure Speech!" }))).rejects.toBeInstanceOf(InvalidInputError);
    await expect(recordDictation(as(actors.childA), { ...dictation(ids.childPage), text: "Synthetic words" } as NewDictation)).rejects.toBeInstanceOf(InvalidInputError);
    expect(await logFor(ids.childPage)).toHaveLength(0);
  });
});

describe("getScribeOptions", () => {
  it("offers the family's parent the book's writing children on a co-authored book", async () => {
    await expect(getScribeOptions(as(actors.parentA), ids.childPage)).resolves.toEqual({
      available: true,
      children: [{ childProfileId: ids.childA, nickname: "Kid A" }],
      creditedChild: ids.childA,
      lockedToOther: false,
    });
    await expect(getScribeOptions(as(actors.parentA), emptyPage)).resolves.toMatchObject({ available: true, creditedChild: null, lockedToOther: false });
  });

  it("says a page whose words are a grown-up's is locked until it is reassigned", async () => {
    await expect(getScribeOptions(as(actors.parentA), ids.coAuthorPage)).resolves.toMatchObject({ available: true, lockedToOther: true });
  });

  it("isn't available to a child, an invited co-author, or on a parent-mode book", async () => {
    await expect(getScribeOptions(as(actors.childA), ids.childPage)).resolves.toMatchObject({ available: false, children: [] });
    await expect(getScribeOptions(as(actors.coAuthorB), ids.coAuthorPage)).resolves.toMatchObject({ available: false, children: [] });
    await expect(getScribeOptions(as(actors.parentA), parentModePage)).resolves.toMatchObject({ available: false, children: [] });
  });

  it("denies another family's parent and child (cross-family) and staff", async () => {
    await expect(getScribeOptions(as(actors.parentC), ids.childPage)).rejects.toMatchObject({ reason: "outside_family" });
    await expect(getScribeOptions(as(actors.childB), ids.childPage)).rejects.toMatchObject({ reason: "outside_family" });
    await expect(getScribeOptions(as(admin), ids.childPage)).rejects.toBeInstanceOf(AccessDeniedError);
  });
});

describe("updatePageText in scribe mode", () => {
  const writerOf = async (pageId: string) => (await db.select({ writer: page.writerContributorId }).from(page).where(eq(page.id, pageId)))[0]?.writer;

  it("credits the first words the parent scribes to the child, not the parent", async () => {
    await updatePageText(as(actors.parentA), emptyPage, "Synthetic dictated words", { scribeFor: ids.childA });
    expect(await writerOf(emptyPage)).toBe(ids.contribChildA);
  });

  it("without scribe mode, the parent's first words credit the parent (unchanged)", async () => {
    await updatePageText(as(actors.parentA), emptyPage, "Synthetic grown-up words");
    const [row] = await db
      .select({ parentUserId: contributor.parentUserId })
      .from(page)
      .innerJoin(contributor, eq(contributor.id, page.writerContributorId))
      .where(eq(page.id, emptyPage));
    expect(row?.parentUserId).toBe(ids.parentA);
  });

  it("keeps the child's credit when the parent scribes more words on the child's page", async () => {
    await updatePageText(as(actors.parentA), ids.childPage, "Synthetic child text, and more", { scribeFor: ids.childA });
    expect(await writerOf(ids.childPage)).toBe(ids.contribChildA);
  });

  it("refuses to scribe on a page whose words are someone else's: credits can't be edited", async () => {
    await expect(updatePageText(as(actors.parentA), ids.coAuthorPage, "Synthetic words", { scribeFor: ids.childA })).rejects.toMatchObject({
      field: "credit",
    });
    expect(await writerOf(ids.coAuthorPage)).toBe(ids.contribParentB);
  });

  it("refuses a child who isn't on the book in a writing role, and a parent-mode book", async () => {
    await expect(updatePageText(as(actors.parentA), emptyPage, "Synthetic words", { scribeFor: ids.siblingA })).rejects.toBeInstanceOf(InvalidInputError);
    await expect(updatePageText(as(actors.parentA), emptyPage, "Synthetic words", { scribeFor: ids.childB })).rejects.toBeInstanceOf(InvalidInputError);
    await expect(updatePageText(as(actors.parentA), parentModePage, "Synthetic words", { scribeFor: ids.childA })).rejects.toMatchObject({ field: "bookMode" });
    expect(await writerOf(emptyPage)).toBeNull();
  });

  it("denies scribing to a child, an invited co-author and another family", async () => {
    await expect(updatePageText(as(actors.childA), ids.childPage, "Synthetic words", { scribeFor: ids.childA })).rejects.toMatchObject({ reason: "child_not_allowed" });
    await expect(updatePageText(as(actors.coAuthorB), ids.coAuthorPage, "Synthetic words", { scribeFor: ids.childA })).rejects.toMatchObject({
      reason: "co_author_not_allowed",
    });
    await expect(updatePageText(as(actors.parentC), emptyPage, "Synthetic words", { scribeFor: ids.childA })).rejects.toMatchObject({ reason: "outside_family" });
  });

  it("denies scribing without VPC", async () => {
    await withRevoked("vpc", async () => {
      await expect(updatePageText(as(actors.parentA), emptyPage, "Synthetic words", { scribeFor: ids.childA })).rejects.toMatchObject({ reason: "consent_required" });
    });
  });
});

describe("consumeDictationQuota (code-review, PR #92)", () => {
  const minute = (m: number) => new Date(Date.UTC(2026, 11, 19, 12, m, 0));

  beforeEach(async () => {
    await db.delete(voiceQuotaWindow);
  });

  it("counts a child's clips against the child and the family, up to the child's limit, in its own windows", async () => {
    for (let i = 0; i < voiceQuotaLimits.child; i++) {
      expect(await consumeDictationQuota(as(actors.childA), ids.childPage, minute(1))).toEqual({ allowed: true });
    }
    expect(await consumeDictationQuota(as(actors.childA), ids.childPage, minute(1))).toEqual({ allowed: false });
    // The refused clip gave back what it took from the family window.
    const rows = await db.select().from(voiceQuotaWindow);
    expect(rows.find((r) => r.scope === "family")?.units).toBe(voiceQuotaLimits.child);
    expect(rows.find((r) => r.scope === "child")?.units).toBe(voiceQuotaLimits.child);
    // Never the AI helpers' quota.
    expect(await db.select().from(aiQuotaWindow)).toHaveLength(0);
    // A new minute, a new window.
    expect(await consumeDictationQuota(as(actors.childA), ids.childPage, minute(2))).toEqual({ allowed: true });
  });

  it("holds the family to its limit, for grown-ups too", async () => {
    for (let i = 0; i < voiceQuotaLimits.family; i++) {
      expect((await consumeDictationQuota(as(actors.parentA), ids.childPage, minute(3))).allowed).toBe(true);
    }
    expect(await consumeDictationQuota(as(actors.parentA), ids.childPage, minute(3))).toEqual({ allowed: false });
    expect(await consumeDictationQuota(as(actors.childA), ids.childPage, minute(3))).toEqual({ allowed: false });
    expect((await db.select().from(voiceQuotaWindow)).find((r) => r.scope === "child")?.units ?? 0).toBe(0);
  });

  it("denies a sibling, another family, staff, jobs, and without voice typing consent; counts nothing", async () => {
    await expect(consumeDictationQuota(as(actors.siblingA), ids.childPage)).rejects.toMatchObject({ reason: "not_a_contributor" });
    await expect(consumeDictationQuota(as(actors.childB), ids.childPage)).rejects.toMatchObject({ reason: "outside_family" });
    await expect(consumeDictationQuota(as(actors.parentC), ids.childPage)).rejects.toMatchObject({ reason: "outside_family" });
    await expect(consumeDictationQuota(as(admin), ids.childPage)).rejects.toMatchObject({ reason: "staff_not_allowed" });
    await expect(consumeDictationQuota(as(retentionJob), ids.childPage)).rejects.toBeInstanceOf(AccessDeniedError);
    await withRevoked("voice_input", async () => {
      await expect(consumeDictationQuota(as(actors.childA), ids.childPage)).rejects.toMatchObject({ reason: "consent_required" });
    });
    expect(await db.select().from(voiceQuotaWindow)).toHaveLength(0);
  });

  it("the nightly AI rate-limit rule deletes voice typing's ended windows too", async () => {
    await consumeDictationQuota(as(actors.childA), ids.childPage, minute(1));
    await purgeExpiredAiQuota(as(retentionJob), minute(5));
    expect(await db.select().from(voiceQuotaWindow)).toHaveLength(0);
  });
});
