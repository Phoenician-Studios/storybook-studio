import type { Actor } from "@storybook-studio/policy";
import { consentPurposes as policyConsentPurposes } from "@storybook-studio/policy";
import { desc, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  AccessDeniedError,
  createBook,
  createChildProfile,
  getBook,
  getChildProfile,
  listBooksSharedWithMe,
  listChildProfiles,
  listFamilyBooks,
  listPages,
  updateBookTitle,
  updatePageText,
  type AccessContext,
  type Database,
} from "../../src/access";
import { asset, auditLog, book, childProfile, consentPurposes, moderationFlag, page } from "../../src/schema";
import { localD1 } from "./d1";
import { actors, ids, revoke, seed } from "./seed";

// Authorization tests for every data-access function, against a local D1:
// allowed, denied and cross-family cases, and the audit row each denial
// writes. SS-28 gates merges on these.

let db: Database;
let dispose: () => Promise<void>;

beforeAll(async () => {
  ({ db, dispose } = await localD1());
  await seed(db);
}, 60_000);

afterAll(async () => {
  await dispose();
});

const as = (actor: Actor): AccessContext => ({ db, actor });

async function lastAudit() {
  const [row] = await db.select().from(auditLog).orderBy(desc(auditLog.occurredAt), desc(auditLog.id)).limit(1);
  return row;
}

async function auditCount(): Promise<number> {
  return (await db.select({ id: auditLog.id }).from(auditLog)).length;
}

/** Expect a denial with this reason, and exactly one new audit row describing it. */
async function expectDenied(run: () => Promise<unknown>, reason: string, target: { type: string; id: string }, actorId: string) {
  const before = await auditCount();
  const error = await run().then(
    () => null,
    (e: unknown) => e,
  );
  expect(error).toBeInstanceOf(AccessDeniedError);
  expect((error as AccessDeniedError).reason).toBe(reason);
  expect(await auditCount()).toBe(before + 1);
  const row = await lastAudit();
  expect(row).toMatchObject({
    action: "authz.denied",
    actorId,
    resourceType: target.type,
    resourceId: target.id,
  });
  expect(row?.metadata).toMatchObject({ reason });
}

describe("enums shared with the policy", () => {
  it("consent purposes match the schema", () => {
    expect([...policyConsentPurposes]).toEqual([...consentPurposes]);
  });
});

describe("child profiles", () => {
  it("parent lists their own family's children, without PIN hashes", async () => {
    const list = await listChildProfiles(as(actors.parentA), ids.famA);
    expect(list.map((c) => c.id).sort()).toEqual([ids.childA, ids.siblingA].sort());
    for (const c of list) expect(c).not.toHaveProperty("pinHash");
  });

  it("denies another family's parent, and logs it", async () => {
    await expectDenied(() => listChildProfiles(as(actors.parentC), ids.famA), "outside_family", { type: "family", id: ids.famA }, ids.parentC);
    const row = await lastAudit();
    expect(row).toMatchObject({ actorType: "parent", familyId: ids.famC });
    expect(row?.metadata).toMatchObject({ attemptedAction: "childProfile.list", resourceFamilyId: ids.famA });
  });

  it("denies a child listing profiles", async () => {
    await expectDenied(() => listChildProfiles(as(actors.childA), ids.famA), "child_not_allowed", { type: "family", id: ids.famA }, ids.childA);
    expect(await lastAudit()).toMatchObject({ actorType: "child", familyId: ids.famA });
  });

  it("lets a child read only their own profile", async () => {
    expect((await getChildProfile(as(actors.childA), ids.childA)).nickname).toBe("Kid A");
    await expectDenied(() => getChildProfile(as(actors.siblingA), ids.childA), "child_not_allowed", { type: "child_profile", id: ids.childA }, ids.siblingA);
  });

  it("denies a co-author and a child of another family", async () => {
    await expectDenied(() => getChildProfile(as(actors.coAuthorB), ids.childA), "outside_family", { type: "child_profile", id: ids.childA }, ids.parentB);
    await expectDenied(() => getChildProfile(as(actors.childB), ids.childA), "outside_family", { type: "child_profile", id: ids.childA }, ids.childB);
  });

  it("treats a missing profile like a denial", async () => {
    await expectDenied(() => getChildProfile(as(actors.parentA), "no-such-child"), "not_found", { type: "child_profile", id: "no-such-child" }, ids.parentA);
  });

  it("creates a profile only once the family has VPC", async () => {
    const created = await createChildProfile(as(actors.parentA), ids.famA, {
      nickname: "Kid New",
      ageBand: "9-12",
      avatar: "avatar-bear",
      pinHash: "hash:synthetic",
    });
    expect(created).toMatchObject({ familyId: ids.famA, nickname: "Kid New" });

    const input = { nickname: "Kid N", ageBand: "5-8", avatar: "avatar-fox", pinHash: "hash:synthetic" } as const;
    await expectDenied(() => createChildProfile(as(actors.parentN), ids.famNoConsent, input), "consent_required", { type: "family", id: ids.famNoConsent }, ids.parentN);
    expect(await db.select().from(childProfile).where(eq(childProfile.familyId, ids.famNoConsent))).toEqual([]);
  });

  it("denies creating a profile in another family or as a child", async () => {
    const input = { nickname: "Kid X", ageBand: "5-8", avatar: "avatar-fox", pinHash: "hash:synthetic" } as const;
    await expectDenied(() => createChildProfile(as(actors.parentC), ids.famA, input), "outside_family", { type: "family", id: ids.famA }, ids.parentC);
    await expectDenied(() => createChildProfile(as(actors.childA), ids.famA, input), "child_not_allowed", { type: "family", id: ids.famA }, ids.childA);
  });
});

describe("books", () => {
  it("family parent and child see the family bookshelf", async () => {
    for (const actor of [actors.parentA, actors.childA, actors.siblingA]) {
      const list = await listFamilyBooks(as(actor), ids.famA);
      expect(list.map((b) => b.id)).toEqual(expect.arrayContaining([ids.bookA, ids.bookA2]));
    }
  });

  it("denies another family's bookshelf", async () => {
    await expectDenied(() => listFamilyBooks(as(actors.childB), ids.famA), "outside_family", { type: "family", id: ids.famA }, ids.childB);
    await expectDenied(() => listFamilyBooks(as(actors.coAuthorB), ids.famA), "outside_family", { type: "family", id: ids.famA }, ids.parentB);
  });

  it("co-author reads only the book they were invited to", async () => {
    expect((await getBook(as(actors.coAuthorB), ids.bookA)).id).toBe(ids.bookA);
    await expectDenied(() => getBook(as(actors.coAuthorB), ids.bookA2), "outside_family", { type: "book", id: ids.bookA2 }, ids.parentB);
    expect((await listBooksSharedWithMe(as(actors.coAuthorB))).map((b) => b.id)).toEqual([ids.bookA]);
    expect(await listBooksSharedWithMe(as(actors.parentC))).toEqual([]);
  });

  it("denies other families and missing books", async () => {
    await expectDenied(() => getBook(as(actors.parentC), ids.bookA), "outside_family", { type: "book", id: ids.bookA }, ids.parentC);
    await expectDenied(() => getBook(as(actors.parentA), "no-such-book"), "not_found", { type: "book", id: "no-such-book" }, ids.parentA);
  });

  it("a child who creates a book can keep editing it; a sibling can't", async () => {
    const created = await createBook(as(actors.siblingA), ids.famA, { title: "Synthetic Sibling Book", mode: "kid" });
    const renamed = await updateBookTitle(as(actors.siblingA), created.id, "Renamed");
    expect(renamed.title).toBe("Renamed");
    await expectDenied(() => updateBookTitle(as(actors.childA), created.id, "Mine now"), "not_a_contributor", { type: "book", id: created.id }, ids.childA);
  });

  it("denies creating a book in another family", async () => {
    await expectDenied(() => createBook(as(actors.coAuthorB), ids.famA, { title: "X", mode: "parent" }), "outside_family", { type: "family", id: ids.famA }, ids.parentB);
  });

  it("co-authors can't change book settings, and a denial changes nothing", async () => {
    await expectDenied(() => updateBookTitle(as(actors.coAuthorB), ids.bookA, "Hijacked"), "co_author_not_allowed", { type: "book", id: ids.bookA }, ids.parentB);
    await expectDenied(() => updateBookTitle(as(actors.parentC), ids.bookA, "Hijacked"), "outside_family", { type: "book", id: ids.bookA }, ids.parentC);
    const [row] = await db.select({ title: book.title }).from(book).where(eq(book.id, ids.bookA));
    expect(row?.title).toBe("Synthetic Book A");
  });
});

describe("pages", () => {
  it("lists pages for the family and the invited co-author only", async () => {
    expect(await listPages(as(actors.childA), ids.bookA)).toHaveLength(2);
    expect(await listPages(as(actors.coAuthorB), ids.bookA)).toHaveLength(2);
    await expectDenied(() => listPages(as(actors.parentC), ids.bookA), "outside_family", { type: "book", id: ids.bookA }, ids.parentC);
    await expectDenied(() => listPages(as(actors.childB), ids.bookA), "outside_family", { type: "book", id: ids.bookA }, ids.childB);
  });

  it("child edits their page; co-author edits only their own", async () => {
    expect((await updatePageText(as(actors.childA), ids.childPage, "New synthetic text")).text).toBe("New synthetic text");
    expect((await updatePageText(as(actors.coAuthorB), ids.coAuthorPage, "Adult synthetic text")).text).toBe("Adult synthetic text");
    await expectDenied(() => updatePageText(as(actors.coAuthorB), ids.childPage, "Overwrite"), "co_author_not_allowed", { type: "page", id: ids.childPage }, ids.parentB);
    const [row] = await db.select({ text: page.text }).from(page).where(eq(page.id, ids.childPage));
    expect(row?.text).toBe("New synthetic text");
  });

  it("denies non-contributing siblings, other families and missing pages", async () => {
    await expectDenied(() => updatePageText(as(actors.siblingA), ids.childPage, "x"), "not_a_contributor", { type: "page", id: ids.childPage }, ids.siblingA);
    await expectDenied(() => updatePageText(as(actors.parentC), ids.childPage, "x"), "outside_family", { type: "page", id: ids.childPage }, ids.parentC);
    await expectDenied(() => updatePageText(as(actors.parentA), "no-such-page", "x"), "not_found", { type: "page", id: "no-such-page" }, ids.parentA);
  });
});

describe("staff", () => {
  const admin: Actor = { kind: "admin", staffId: "staff-1" };
  const bookFor = (id: string) => getBook(as(admin), id);

  it("can't read a book that isn't under review", async () => {
    await expectDenied(() => bookFor(ids.bookA2), "staff_not_allowed", { type: "book", id: ids.bookA2 }, "staff-1");
    expect(await lastAudit()).toMatchObject({ actorType: "staff", familyId: ids.famA });
  });

  it("can read a book while a flag on one of its pages is open, and not after", async () => {
    const [flag] = await db
      .insert(moderationFlag)
      .values({ familyId: ids.famA, pageId: ids.childPage, source: "text_filter", category: "personal_info" })
      .returning({ id: moderationFlag.id });
    expect((await bookFor(ids.bookA)).id).toBe(ids.bookA);
    expect(await listPages(as(admin), ids.bookA)).toHaveLength(2);

    await db.update(moderationFlag).set({ status: "resolved" }).where(eq(moderationFlag.id, flag!.id));
    await expectDenied(() => bookFor(ids.bookA), "staff_not_allowed", { type: "book", id: ids.bookA }, "staff-1");
  });

  it("can read a book while a flag on one of its assets is open", async () => {
    const [drawing] = await db
      .insert(asset)
      .values({ familyId: ids.famA, bookId: ids.bookA2, kind: "drawing", r2Key: "test/synthetic-drawing", contentType: "image/png" })
      .returning({ id: asset.id });
    await db.insert(moderationFlag).values({ familyId: ids.famA, assetId: drawing!.id, source: "image_moderation", category: "unsafe_image" });
    expect((await bookFor(ids.bookA2)).id).toBe(ids.bookA2);
  });
});

describe("audit rows hold IDs only", () => {
  it("never copy page text or nicknames into the metadata", async () => {
    const rows = await db.select().from(auditLog);
    expect(rows.length).toBeGreaterThan(0);
    const dump = JSON.stringify(rows);
    for (const content of ["Synthetic child text", "New synthetic text", "Kid A", "Overwrite", "Hijacked", "hash:synthetic"]) {
      expect(dump).not.toContain(content);
    }
  });
});

// Runs last: revoking consent changes family A for the rest of the file.
describe("revoking co-author consent", () => {
  it("ends the co-author's access at once", async () => {
    await revoke(db, ids.famA, "co_authors", ids.parentA);
    expect(await listBooksSharedWithMe(as(actors.coAuthorB))).toEqual([]);
    await expectDenied(() => getBook(as(actors.coAuthorB), ids.bookA), "consent_required", { type: "book", id: ids.bookA }, ids.parentB);
    expect((await getBook(as(actors.parentA), ids.bookA)).id).toBe(ids.bookA);
  });
});
