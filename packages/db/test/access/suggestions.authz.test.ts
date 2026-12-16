import type { Actor, SystemActor } from "@storybook-studio/policy";
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  AccessDeniedError,
  createSuggestion,
  decideSuggestion,
  InvalidInputError,
  listSuggestions,
  purgeDecidedSuggestions,
  type AccessContext,
  type Database,
} from "../../src/access";
import { auditLog, family, moderationFlag, page, suggestion } from "../../src/schema";
import { localD1 } from "./d1";
import { actors, ids, seed } from "./seed";

// Suggestions, not overwrites (SS-90), against a local D1. Synthetic data only.

let db: Database;
let dispose: () => Promise<void>;
const as = (actor: Actor): AccessContext => ({ db, actor });
const admin: Actor = { kind: "admin", staffId: "staff-1" };
const retentionJob: SystemActor = { kind: "system", job: "retention" };
const phone = "Try: Pip called 555-010-0199 to say hi.";

const auditCount = async () => (await db.select({ id: auditLog.id }).from(auditLog)).length;
const stored = async () => db.select().from(suggestion).where(eq(suggestion.pageId, ids.childPage));
const pageText = async () => (await db.select({ text: page.text }).from(page).where(eq(page.id, ids.childPage)))[0]?.text;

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

async function suggest(actor: Actor, text = "The dragon flew over the hill.") {
  await createSuggestion(as(actor), ids.childPage, { kind: "words", text });
  const rows = await stored();
  return rows[rows.length - 1]!.id;
}

beforeAll(async () => {
  ({ db, dispose } = await localD1());
  await seed(db);
}, 60_000);

afterAll(async () => {
  await dispose();
});

beforeEach(async () => {
  await db.delete(suggestion);
  await db.update(family).set({ legalHold: false }).where(eq(family.id, ids.famA));
  await db.update(page).set({ text: "Synthetic child text" }).where(eq(page.id, ids.childPage));
});

describe("createSuggestion", () => {
  it("allowed: an invited co-author and the family's parent leave words or a note on a child's page", async () => {
    expect(await createSuggestion(as(actors.coAuthorB), ids.childPage, { kind: "words", text: "The dragon flew home." })).toEqual({ stored: true });
    expect(await createSuggestion(as(actors.parentA), ids.childPage, { kind: "note", text: "I love this page!", sticker: "heart" })).toEqual({
      stored: true,
    });
    const rows = await stored();
    expect(rows.map((r) => [r.authorParentUserId, r.kind, r.sticker])).toEqual([
      [ids.parentB, "words", null],
      [ids.parentA, "note", "heart"],
    ]);
    // The child's words are untouched until the child takes one.
    expect(await pageText()).toBe("Synthetic child text");
  });

  it("a suggestion the filter flags is never stored; the flag is recorded against the page", async () => {
    expect(await createSuggestion(as(actors.coAuthorB), ids.childPage, { kind: "words", text: phone })).toEqual({ stored: false });
    expect(await stored()).toHaveLength(0);
    const flags = await db.select().from(moderationFlag).where(and(eq(moderationFlag.pageId, ids.childPage), eq(moderationFlag.field, "suggestion")));
    expect(flags.map((f) => f.category)).toContain("personal_info");
    await db.delete(moderationFlag).where(eq(moderationFlag.field, "suggestion"));
  });

  it("refuses bad input: blank text, a sticker on new words, an unknown sticker", async () => {
    await expect(createSuggestion(as(actors.parentA), ids.childPage, { kind: "words", text: "   " })).rejects.toBeInstanceOf(InvalidInputError);
    await expect(
      createSuggestion(as(actors.parentA), ids.childPage, { kind: "words", text: "Hi", sticker: "star" } as unknown as { kind: "words"; text: string }),
    ).rejects.toBeInstanceOf(InvalidInputError);
    await expect(
      createSuggestion(as(actors.parentA), ids.childPage, { kind: "note", text: "Hi", sticker: "rocket" as "star" }),
    ).rejects.toBeInstanceOf(InvalidInputError);
    expect(await stored()).toHaveLength(0);
  });

  it("denied: children, another family, staff and a missing page", async () => {
    await expectDenied(() => createSuggestion(as(actors.childA), ids.childPage, { kind: "words", text: "Hi" }), "child_not_allowed");
    await expectDenied(() => createSuggestion(as(actors.siblingA), ids.childPage, { kind: "words", text: "Hi" }), "child_not_allowed");
    await expectDenied(() => createSuggestion(as(actors.parentC), ids.childPage, { kind: "words", text: "Hi" }), "outside_family");
    await expectDenied(() => createSuggestion(as(admin), ids.childPage, { kind: "words", text: "Hi" }), "staff_not_allowed");
    await expectDenied(() => createSuggestion(as(actors.parentA), "no-such-page", { kind: "words", text: "Hi" }), "not_found");
    expect(await stored()).toHaveLength(0);
  });
});

describe("listSuggestions", () => {
  it("allowed: the child reads open suggestions, oldest first, with whether they're from the family, never who by ID", async () => {
    await suggest(actors.coAuthorB);
    await createSuggestion(as(actors.parentA), ids.childPage, { kind: "note", text: "Great colours!", sticker: "star" });
    const list = await listSuggestions(as(actors.childA), ids.childPage);
    expect(list.map((s) => [s.kind, s.sticker, s.text, s.fromFamily])).toEqual([
      ["words", null, "The dragon flew over the hill.", false],
      ["note", "star", "Great colours!", true],
    ]);
    expect(JSON.stringify(list)).not.toContain(ids.parentB);
  });

  it("denied: another family, staff and a missing page", async () => {
    await expectDenied(() => listSuggestions(as(actors.parentC), ids.childPage), "outside_family");
    await expectDenied(() => listSuggestions(as(admin), ids.childPage), "staff_not_allowed");
    await expectDenied(() => listSuggestions(as(actors.childA), "no-such-page"), "not_found");
  });
});

describe("decideSuggestion", () => {
  it("allowed: the child takes new words as their own edit; the credit stays theirs and the suggestion is gone", async () => {
    const id = await suggest(actors.coAuthorB);
    expect(await decideSuggestion(as(actors.childA), id, "take")).toEqual({ text: "The dragon flew over the hill." });
    expect(await pageText()).toBe("The dragon flew over the hill.");
    const [credit] = await db.select({ w: page.writerContributorId }).from(page).where(eq(page.id, ids.childPage));
    expect(credit?.w).toBe(ids.contribChildA);
    expect(await stored()).toHaveLength(0);
  });

  it("allowed: dismissing, or taking a note, leaves the words alone; the family's parent may dismiss too", async () => {
    const words = await suggest(actors.coAuthorB);
    await createSuggestion(as(actors.parentA), ids.childPage, { kind: "note", text: "Nice!" });
    const note = (await stored()).find((r) => r.kind === "note")!.id;
    expect(await decideSuggestion(as(actors.childA), note, "take")).toEqual({ text: null });
    expect(await decideSuggestion(as(actors.parentA), words, "dismiss")).toEqual({ text: null });
    expect(await pageText()).toBe("Synthetic child text");
    expect(await stored()).toHaveLength(0);
  });

  it("denied: a sibling, the co-author who wrote it, another family, staff; a decided or missing suggestion is not found", async () => {
    const id = await suggest(actors.coAuthorB);
    await expectDenied(() => decideSuggestion(as(actors.siblingA), id, "take"), "not_your_page");
    await expectDenied(() => decideSuggestion(as(actors.coAuthorB), id, "dismiss"), "co_author_not_allowed");
    await expectDenied(() => decideSuggestion(as(actors.parentC), id, "dismiss"), "outside_family");
    await expectDenied(() => decideSuggestion(as(admin), id, "dismiss"), "staff_not_allowed");
    expect(await pageText()).toBe("Synthetic child text");
    await decideSuggestion(as(actors.childA), id, "dismiss");
    await expectDenied(() => decideSuggestion(as(actors.childA), id, "take"), "not_found");
    await expectDenied(() => decideSuggestion(as(actors.childA), "no-such-suggestion", "take"), "not_found");
    await expect(decideSuggestion(as(actors.childA), id, "keep" as "take")).rejects.toBeInstanceOf(InvalidInputError);
  });

  it("on legal hold, a decided suggestion is kept but hidden; the nightly rule deletes it once the hold ends", async () => {
    const id = await suggest(actors.coAuthorB);
    await db.update(family).set({ legalHold: true }).where(eq(family.id, ids.famA));
    await decideSuggestion(as(actors.childA), id, "dismiss");
    expect(await stored()).toHaveLength(1);
    expect(await listSuggestions(as(actors.childA), ids.childPage)).toEqual([]);
    expect(await purgeDecidedSuggestions(as(retentionJob))).toEqual({ deleted: 0, held: 1, filesPending: 0 });
    await db.update(family).set({ legalHold: false }).where(eq(family.id, ids.famA));
    expect(await purgeDecidedSuggestions(as(retentionJob))).toEqual({ deleted: 1, held: 0, filesPending: 0 });
    expect(await stored()).toHaveLength(0);
  });
});

describe("purgeDecidedSuggestions", () => {
  it("denied: anyone but the retention job, when there is something to delete", async () => {
    const id = await suggest(actors.coAuthorB);
    await db.update(suggestion).set({ decidedAt: new Date() }).where(eq(suggestion.id, id));
    await expectDenied(() => purgeDecidedSuggestions(as(actors.parentA)), "system_only");
    expect(await stored()).toHaveLength(1);
  });
});
