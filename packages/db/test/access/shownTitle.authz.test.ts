import type { Actor } from "@storybook-studio/policy";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  getBook,
  getBookForReading,
  getChildDataOverview,
  listBooksSharedWithMe,
  listFamilyBooks,
  listFamilyTurns,
  listMyChildBooks,
  listRetentionNotices,
  passTurn,
  updateBookTitle,
  type AccessContext,
  type Database,
} from "../../src/access";
import { book, cover, retentionWarning } from "../../src/schema";
import { localD1 } from "./d1";
import { actors, ids, seed } from "./seed";

// Every read that names a book uses its cover's title, else its own name
// (SS-219), and never another book's. The share link reads are in
// shareLinks.authz.test.ts. Synthetic data only.

let db: Database;
let dispose: () => Promise<void>;
const as = (actor: Actor): AccessContext => ({ db, actor });

beforeAll(async () => {
  ({ db, dispose } = await localD1());
  await seed(db);
  await passTurn(as(actors.parentA), ids.bookA, { next: { kind: "child", childProfileId: ids.childA }, pageNumber: 1, task: "draw" });
  await db.update(book).set({ status: "draft" }).where(eq(book.id, ids.bookA));
  const later = new Date(Date.now() + 86_400_000);
  await db.insert(retentionWarning).values({ familyId: ids.famA, bookId: ids.bookA, kind: "untouched_draft", stage: "draft_11_months", recordedAt: later, deletesAfter: later });
}, 60_000);

afterAll(async () => {
  await dispose();
});

const parentA = () => as(actors.parentA);
const reads: readonly (readonly [string, () => Promise<string | undefined>])[] = [
  ["listFamilyBooks", async () => (await listFamilyBooks(parentA(), ids.famA)).find((b) => b.id === ids.bookA)?.title],
  ["getBook", async () => (await getBook(parentA(), ids.bookA)).title],
  ["getBookForReading", async () => (await getBookForReading(parentA(), ids.bookA)).title],
  ["listBooksSharedWithMe", async () => (await listBooksSharedWithMe(as(actors.coAuthorB))).find((b) => b.id === ids.bookA)?.title],
  ["listMyChildBooks", async () => (await listMyChildBooks(as(actors.childA))).find((b) => b.id === ids.bookA)?.title],
  ["listFamilyTurns", async () => (await listFamilyTurns(parentA(), ids.famA)).find((t) => t.bookId === ids.bookA)?.title],
  ["listRetentionNotices", async () => (await listRetentionNotices(parentA(), ids.famA)).find((n) => n.bookId === ids.bookA)?.title],
  [
    "getChildDataOverview",
    async () => (await getChildDataOverview(parentA(), ids.famA)).children.flatMap((c) => c.books).find((b) => b.id === ids.bookA)?.title,
  ],
];

describe("the name a book is shown by", () => {
  it.each(reads)("%s: the cover's title, else the book's own name", async (_name, title) => {
    await db.delete(cover);
    // Another book's cover title never leaks in.
    await db.insert(cover).values({ bookId: ids.bookA2, title: "Synthetic Other Cover" });
    expect(await title()).toBe("Synthetic Book A");
    await db.insert(cover).values({ bookId: ids.bookA, title: "  " });
    expect(await title()).toBe("Synthetic Book A");
    await db.update(cover).set({ title: "Synthetic Cover" }).where(eq(cover.bookId, ids.bookA));
    expect(await title()).toBe("Synthetic Cover");
  });

  it("renaming the book returns the name it saved, whatever the cover says", async () => {
    expect((await updateBookTitle(parentA(), ids.bookA, "Synthetic Rename")).title).toBe("Synthetic Rename");
  });
});
