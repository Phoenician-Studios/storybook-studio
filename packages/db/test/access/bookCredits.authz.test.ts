import type { Actor } from "@storybook-studio/policy";
import { and, asc, eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  AccessDeniedError,
  createBook,
  createOutlinePages,
  getBookCredits,
  InvalidInputError,
  reassignPageCredit,
  setBookContributor,
  updateCoverText,
  updatePageText,
  type AccessContext,
  type Database,
} from "../../src/access";
import { aiUseLog, auditLog, page } from "../../src/schema";
import { localD1 } from "./d1";
import { actors, ids, seed } from "./seed";

// Book credits (SS-92), against a local D1: generated from page credits and
// the AI-use log on every read; there is nothing to write. Synthetic data only.

let db: Database;
let dispose: () => Promise<void>;
const as = (actor: Actor): AccessContext => ({ db, actor });
const admin: Actor = { kind: "admin", staffId: "staff-1" };
const sibling = { kind: "child", childProfileId: ids.siblingA } as const;
let bookId: string;
let pageIds: string[];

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
}, 60_000);

afterAll(async () => {
  await dispose();
});

beforeEach(async () => {
  bookId = (await createBook(as(actors.childA), ids.famA, { title: "", mode: "kid" })).id;
  pageIds = (await db.select({ id: page.id }).from(page).where(eq(page.bookId, bookId)).orderBy(asc(page.position))).map((p) => p.id);
});

describe("getBookCredits", () => {
  it("has no credit line while no page is credited", async () => {
    const credits = await getBookCredits(as(actors.parentA), bookId);
    expect(credits).toMatchObject({ writers: [], illustrators: [], authors: [], polishedWithAiHelpers: false, line: null });
  });

  it("allowed: generated from page credits on every read; someone on the book who made no page isn't credited", async () => {
    await createOutlinePages(as(actors.childA), bookId, 12);
    await setBookContributor(as(actors.parentA), bookId, sibling, ["writer"]);
    pageIds = (await db.select({ id: page.id }).from(page).where(eq(page.bookId, bookId)).orderBy(asc(page.position))).map((p) => p.id);
    const first = await getBookCredits(as(actors.childA), bookId);
    expect(first.line).toBe("Story and art by Kid A");
    expect(JSON.stringify(first)).not.toContain("Kid S");
    // The sibling writes a page: the next read credits them, no save of the credit needed.
    await reassignPageCredit(as(actors.parentA), pageIds[3]!, "writer", sibling);
    const second = await getBookCredits(as(actors.parentA), bookId);
    expect(second.writers.map((a) => (a.kind === "child" ? a.nickname : a.displayName))).toEqual(["Kid A", "Kid S"]);
    expect(second.line).toBe("Story by Kid A and Kid S · Pictures by Kid A");
    expect(second.authors).toHaveLength(2);
  });

  it("says 'polished with AI helpers' once a credited AI helper is in the log, and never shows a grown-up's account name", async () => {
    await createOutlinePages(as(actors.parentA), bookId, 12);
    pageIds = (await db.select({ id: page.id }).from(page).where(eq(page.bookId, bookId)).orderBy(asc(page.position))).map((p) => p.id);
    await db.update(page).set({ writerContributorId: null, illustratorContributorId: null }).where(eq(page.bookId, bookId));
    await updatePageText(as(actors.parentA), pageIds[0]!, "Synthetic grown-up words");
    const before = await getBookCredits(as(actors.parentA), bookId);
    expect(before.line).toBe("Story by A grown-up");
    expect(JSON.stringify(before)).not.toContain("Parent A");
    await db.insert(aiUseLog).values({
      id: "ai-log-credits",
      familyId: ids.famA,
      bookId,
      pageId: pageIds[0]!,
      actorType: "parent",
      feature: "story_coach",
      provider: "anthropic",
      model: "synthetic-model",
      occurredAt: new Date(),
    });
    const after = await getBookCredits(as(actors.parentA), bookId);
    expect(after.polishedWithAiHelpers).toBe(true);
    expect(after.line).toBe("Story by A grown-up · polished with AI helpers");
    await db.delete(aiUseLog).where(and(eq(aiUseLog.id, "ai-log-credits")));
  });

  it("can't be written: the cover's words refuse a credit, even from the family's parent", async () => {
    for (const field of ["credits", "authors", "byline"]) {
      await expect(
        updateCoverText(as(actors.parentA), bookId, { title: "Synthetic", [field]: "Story by Someone Else" } as unknown as { title: string }),
      ).rejects.toBeInstanceOf(InvalidInputError);
    }
  });

  it("denied: another family, staff and a missing book", async () => {
    await expectDenied(() => getBookCredits(as(actors.parentC), bookId), "outside_family");
    await expectDenied(() => getBookCredits(as(admin), bookId), "staff_not_allowed");
    await expectDenied(() => getBookCredits(as(actors.parentA), "no-such-book"), "not_found");
  });
});
