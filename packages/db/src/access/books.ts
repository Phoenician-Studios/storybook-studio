import { decide, type PersonRef } from "@storybook-studio/policy";
import { and, desc, eq, inArray, ne, sql } from "drizzle-orm";
import { book, bookModes, contributor, page, storyPlan } from "../schema";
import { authorize } from "./authorize";
import type { AccessContext } from "./context";
import { InvalidInputError } from "./errors";
import { loadBookResource, loadFamilyScope } from "./loaders";
import { shownTitle } from "./shownTitle";
import { heroOf, type StoryPlanAnswer } from "./storyPlans";
import { authorizeFlagging, checkFor, flagStatements, scanStoryText, type StoryTextCheck } from "./storyText";

export interface BookView {
  readonly id: string;
  readonly familyId: string;
  /** What screens call the book: the cover's title, else the book's own name (`shownTitle`). */
  readonly title: string;
  readonly mode: (typeof bookModes)[number];
  readonly status: "draft" | "review" | "approved" | "printed";
  readonly lastEditedAt: Date;
  /** Whether the printed book ends with the "Original art" spread: the grown-up's choice at the last approval (SS-131). */
  readonly originalArtSpread: boolean;
}

const viewColumns = {
  id: book.id,
  familyId: book.familyId,
  title: shownTitle,
  mode: book.mode,
  status: book.status,
  lastEditedAt: book.lastEditedAt,
  originalArtSpread: book.originalArtSpread,
};

const maxTitleLength = 120;

function cleanTitle(title: string): string {
  const trimmed = title.trim();
  if (trimmed.length > maxTitleLength) throw new InvalidInputError("title");
  return trimmed;
}

/** A book on the family bookshelf (SS-229), with what the shelf needs to name it and open it. */
export type FamilyBook = BookView & {
  /** From its plan, to name it by while it has no title. */
  readonly hero: StoryPlanAnswer | null;
  /** Whether its pages have been made, so it opens at page 1 rather than its plan. */
  readonly hasPages: boolean;
};

/**
 * The family's bookshelf: every book the family owns. A child who lists it
 * never gets the hero of a grown-up's plan on a parent-mode book (SS-69).
 */
export async function listFamilyBooks(ctx: AccessContext, familyId: string): Promise<FamilyBook[]> {
  const family = await loadFamilyScope(ctx.db, familyId);
  await authorize(ctx, "book.list", { type: "family", family }, { type: "family", id: familyId });
  const rows = await ctx.db
    .select({
      view: viewColumns,
      structure: storyPlan.structure,
      answers: storyPlan.answers,
      pages: sql<number>`EXISTS (SELECT 1 FROM ${page} WHERE ${page.bookId} = ${book.id})`,
    })
    .from(book)
    .leftJoin(storyPlan, eq(storyPlan.bookId, book.id))
    .where(eq(book.familyId, familyId))
    .orderBy(desc(book.lastEditedAt));
  return rows.map(({ view, structure, answers, pages }) => ({
    ...view,
    hero: structure === null || (ctx.actor.kind === "child" && hidesPlan(structure, view.mode)) ? null : heroOf(structure, answers),
    hasPages: Number(pages) === 1,
  }));
}

/** A grown-up's plan on a parent-mode book isn't the child's to see (SS-69). */
const hidesPlan = (structure: string, mode: BookView["mode"]) => structure === "parent_board" && mode === "parent";

/**
 * One of the child's own books (SS-218). `hero` is from its plan, to name it by while it has no title.
 */
export type MyChildBook = BookView & { readonly hero: StoryPlanAnswer | null };

/**
 * The signed-in child's own books for their home (SS-217): the ones in their
 * family they have a role on, newest first. A sibling's book and a grown-up's
 * own draft stay off it. Empty for anyone who isn't a child. A grown-up's
 * plan on a parent-mode book isn't the child's to see (SS-69), so its hero isn't either.
 */
export async function listMyChildBooks(ctx: AccessContext): Promise<MyChildBook[]> {
  const { actor } = ctx;
  if (actor.kind !== "child") return [];
  const family = await loadFamilyScope(ctx.db, actor.familyId);
  await authorize(ctx, "book.list", { type: "family", family }, { type: "family", id: actor.familyId });
  const mine = ctx.db.select({ id: contributor.bookId }).from(contributor).where(eq(contributor.childProfileId, actor.childProfileId));
  const rows = await ctx.db
    .select({ view: viewColumns, structure: storyPlan.structure, answers: storyPlan.answers })
    .from(book)
    .leftJoin(storyPlan, eq(storyPlan.bookId, book.id))
    .where(and(eq(book.familyId, actor.familyId), inArray(book.id, mine)))
    .orderBy(desc(book.lastEditedAt));
  return rows.map(({ view, structure, answers }) => ({
    ...view,
    hero: structure === null || hidesPlan(structure, view.mode) ? null : heroOf(structure, answers),
  }));
}

/**
 * Books in other families that the signed-in parent was invited to as a
 * co-author. Each one is checked with the policy, so a book drops out as soon
 * as its family revokes co-author consent or removes the invitation.
 */
export async function listBooksSharedWithMe(ctx: AccessContext): Promise<BookView[]> {
  const { actor } = ctx;
  if (actor.kind !== "parent") return [];

  const invited = await ctx.db
    .selectDistinct({ bookId: contributor.bookId })
    .from(contributor)
    .innerJoin(book, eq(contributor.bookId, book.id))
    .where(and(eq(contributor.parentUserId, actor.parentUserId), ne(book.familyId, actor.familyId)));

  const books: BookView[] = [];
  for (const { bookId } of invited) {
    const resource = await loadBookResource(ctx.db, bookId);
    if (resource === null || !decide(actor, "book.read", resource).allowed) continue;
    const [row] = await ctx.db.select(viewColumns).from(book).where(eq(book.id, bookId));
    if (row) books.push(row);
  }
  return books;
}

export async function getBook(ctx: AccessContext, bookId: string): Promise<BookView> {
  const resource = await loadBookResource(ctx.db, bookId);
  await authorize(ctx, "book.read", resource, { type: "book", id: bookId });
  const [row] = await ctx.db.select(viewColumns).from(book).where(eq(book.id, bookId));
  if (!row) throw new Error("Book disappeared after authorization");
  return row;
}

export interface NewBook {
  readonly title: string;
  readonly mode: (typeof bookModes)[number];
}

/**
 * Create a book in the family. The creator (parent or child) is added as the
 * book's writer and illustrator contributor, so their page credits work and a
 * child can keep editing the book they started.
 */
export async function createBook(ctx: AccessContext, familyId: string, input: NewBook): Promise<BookView> {
  const family = await loadFamilyScope(ctx.db, familyId);
  await authorize(ctx, "book.create", { type: "family", family }, { type: "family", id: familyId });

  const title = cleanTitle(input.title);
  if (!bookModes.includes(input.mode)) throw new InvalidInputError("mode");

  const creator: PersonRef | null =
    ctx.actor.kind === "parent"
      ? { kind: "parent", parentUserId: ctx.actor.parentUserId }
      : ctx.actor.kind === "child"
        ? { kind: "child", childProfileId: ctx.actor.childProfileId }
        : null;
  if (creator === null) throw new Error("Policy allowed book.create for a non-family actor");

  const bookId = crypto.randomUUID();
  const person =
    creator.kind === "parent" ? { parentUserId: creator.parentUserId } : { childProfileId: creator.childProfileId };

  // D1 has no interactive transactions; a batch runs atomically.
  await ctx.db.batch([
    ctx.db.insert(book).values({ id: bookId, familyId, title, mode: input.mode }),
    ctx.db.insert(contributor).values([
      { bookId, role: "writer", ...person },
      { bookId, role: "illustrator", ...person },
    ]),
  ]);
  return getBook(ctx, bookId);
}

/** A saved book, with what the story-text filter found in its title (SS-106). */
export type SavedBookView = BookView & { readonly textCheck: StoryTextCheck };

/** Rename the book. The story-text filter (SS-106) scans the title in the same batch. */
export async function updateBookTitle(ctx: AccessContext, bookId: string, title: string): Promise<SavedBookView> {
  const resource = await loadBookResource(ctx.db, bookId);
  await authorize(ctx, "book.update", resource, { type: "book", id: bookId });
  if (typeof title !== "string") throw new InvalidInputError("title");
  const clean = cleanTitle(title);
  if (resource === null) throw new Error("authorize() lets a missing book through");
  await authorizeFlagging(ctx, resource, bookId);

  const found = scanStoryText(clean);
  const now = new Date();
  const target = { familyId: resource.family.familyId, bookId, pageId: null, field: "book_title" } as const;
  await ctx.db.batch([
    ctx.db
      .update(book)
      .set({ title: clean, titleUpdatedAt: sql`CASE WHEN ${book.title} IS ${clean} THEN ${book.titleUpdatedAt} ELSE ${now.getTime()} END`, lastEditedAt: now })
      .where(eq(book.id, bookId)),
    ...flagStatements(ctx.db, target, found, now, { kind: "stored", text: clean }),
  ]);
  return { ...(await getBook(ctx, bookId)), title: clean, textCheck: checkFor(found) };
}
