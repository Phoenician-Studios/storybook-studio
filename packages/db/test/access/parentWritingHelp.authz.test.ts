import type { Actor, SystemActor } from "@storybook-studio/policy";
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { AccessDeniedError, getParentWritingHelpSource, InvalidInputError, type AccessContext, type Database } from "../../src/access";
import { auditLog, aiUseLog, contributor, moderationFlag, page } from "../../src/schema";
import { localD1 } from "./d1";
import { actors, grant, ids, revoke, seed } from "./seed";

// Authorization tests for parent-mode writing help (SS-80), against a local
// D1: the family's parent on a parent-mode book only. Synthetic data only.

let db: Database;
let dispose: () => Promise<void>;
const as = (actor: Actor): AccessContext => ({ db, actor });
const retentionJob: SystemActor = { kind: "system", job: "retention" };
const admin: Actor = { kind: "admin", staffId: "staff-1" };
const parentWords = "Synthetic parent words about a sleepy owl.";

beforeAll(async () => {
  ({ db, dispose } = await localD1());
  await seed(db);
  await grant(db, ids.famA, ["ai_features"], ids.parentA);
  await grant(db, ids.famB, ["ai_features"], ids.parentB);
  await db.insert(contributor).values({ id: "contrib-parent-a", bookId: ids.bookA2, parentUserId: ids.parentA, role: "writer" });
  await db.insert(page).values({ id: "page-parent", bookId: ids.bookA2, position: 0, text: parentWords, writerContributorId: "contrib-parent-a" });
});

afterAll(async () => {
  await dispose();
});

async function deniedWith(actor: Actor, pageId: string, reason: string) {
  const error = await getParentWritingHelpSource(as(actor), { pageId }).catch((e: unknown) => e);
  expect(error).toBeInstanceOf(AccessDeniedError);
  expect((error as AccessDeniedError).reason).toBe(reason);
}

describe("getParentWritingHelpSource: allowed", () => {
  it("gives the family's parent the page's saved words on their parent-mode book, with the scope from D1", async () => {
    expect(await getParentWritingHelpSource(as(actors.parentA), { pageId: "page-parent" })).toEqual({
      scope: { familyId: ids.famA, bookId: ids.bookA2, childProfileId: null },
      pageId: "page-parent",
      text: parentWords,
    });
  });
});

describe("getParentWritingHelpSource: denied", () => {
  it("a child, even in their own family", async () => {
    await deniedWith(actors.childA, "page-parent", "child_not_allowed");
    await deniedWith(actors.childA, ids.childPage, "child_not_allowed");
  });

  it("an invited co-author, even on their own page", async () => {
    await deniedWith(actors.coAuthorB, ids.coAuthorPage, "co_author_not_allowed");
  });

  it("cross-family parents and children", async () => {
    await deniedWith(actors.parentC, "page-parent", "outside_family");
    await deniedWith(actors.childB, "page-parent", "outside_family");
  });

  it("staff and background jobs", async () => {
    await deniedWith(admin, "page-parent", "staff_not_allowed");
    await expect(getParentWritingHelpSource(as(retentionJob), { pageId: "page-parent" })).rejects.toBeInstanceOf(AccessDeniedError);
  });

  it("a missing page looks like any denial, and is audited", async () => {
    await deniedWith(actors.parentA, "page-missing", "not_found");
    const rows = await db.select().from(auditLog).where(and(eq(auditLog.action, "authz.denied"), eq(auditLog.resourceId, "page-missing")));
    expect(rows.length).toBeGreaterThan(0);
  });

  it("the family's parent on a book that isn't in parent mode (a kid or co-authored book)", async () => {
    await expect(getParentWritingHelpSource(as(actors.parentA), { pageId: ids.childPage })).rejects.toEqual(new InvalidInputError("bookMode"));
  });

  it("without the family's ai_features consent, then again once it is back", async () => {
    await revoke(db, ids.famA, "ai_features", ids.parentA);
    await deniedWith(actors.parentA, "page-parent", "consent_required");
    await grant(db, ids.famA, ["ai_features"], ids.parentA);
    await expect(getParentWritingHelpSource(as(actors.parentA), { pageId: "page-parent" })).resolves.toMatchObject({ text: parentWords });
  });

  it("refuses bad input before reading anything", async () => {
    for (const input of [{ pageId: "" }, { pageId: "page-parent", text: "write my book" }, {}] as unknown as { pageId: string }[]) {
      await expect(getParentWritingHelpSource(as(actors.parentA), input)).rejects.toBeInstanceOf(InvalidInputError);
    }
  });
});

describe("parent_writing_help in the AI-use log and moderation flags (migration 0029)", () => {
  it("D1 accepts the new feature in both tables", async () => {
    await db.insert(aiUseLog).values({ familyId: ids.famA, bookId: ids.bookA2, pageId: "page-parent", actorType: "parent", childProfileId: null, feature: "parent_writing_help", provider: "synthetic", model: "synthetic", occurredAt: new Date() });
    await db.insert(moderationFlag).values({ familyId: ids.famA, bookId: ids.bookA2, pageId: "page-parent", source: "ai_output", category: "profanity", aiFeature: "parent_writing_help" });
    expect(await db.select({ feature: aiUseLog.feature }).from(aiUseLog).where(eq(aiUseLog.pageId, "page-parent"))).toEqual([{ feature: "parent_writing_help" }]);
  });
});
