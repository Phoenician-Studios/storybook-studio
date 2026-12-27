import { can } from "@storybook-studio/policy";
import { and, asc, eq, sql } from "drizzle-orm";
import { book, contributor, page, pageLayouts, storyPageCounts, storyPlan } from "../schema";
import { authorize } from "./authorize";
import type { AccessContext } from "./context";
import { creditFor } from "./credits";
import { InvalidInputError } from "./errors";
import { loadBookResource, loadPageResource } from "./loaders";
import { pageSnapshotStatements, removesMostWords } from "./pageVersions";
import { authorizeFlagging, checkFor, flagStatements, scanStoryText, type StoryTextCheck } from "./storyText";
import { scribeCreditFor } from "./voiceTyping";

export interface PageView {
  readonly id: string;
  readonly bookId: string;
  readonly position: number;
  readonly layout: (typeof pageLayouts)[number];
  readonly text: string;
  readonly writerContributorId: string | null;
  readonly illustratorContributorId: string | null;
  /** The page's drawing (SS-73): read it through `issueAssetDownloadUrl`. */
  readonly drawingAssetId: string | null;
}

const viewColumns = {
  id: page.id,
  bookId: page.bookId,
  position: page.position,
  layout: page.layout,
  text: page.text,
  writerContributorId: page.writerContributorId,
  illustratorContributorId: page.illustratorContributorId,
  drawingAssetId: page.drawingAssetId,
};

const maxPageTextLength = 2000;

/** A book's pages in order. Reading the book is enough to read its pages. */
export async function listPages(ctx: AccessContext, bookId: string): Promise<PageView[]> {
  const resource = await loadBookResource(ctx.db, bookId);
  await authorize(ctx, "book.read", resource, { type: "book", id: bookId });
  return ctx.db.select(viewColumns).from(page).where(eq(page.bookId, bookId)).orderBy(asc(page.position));
}

/** Change a page's layout (SS-70), as `page.update`. The words and the drawing stay. */
export async function updatePageLayout(ctx: AccessContext, pageId: string, layout: string): Promise<PageView> {
  const resource = await loadPageResource(ctx.db, pageId);
  await authorize(ctx, "page.update", resource, { type: "page", id: pageId });
  if (!(pageLayouts as readonly string[]).includes(layout)) throw new InvalidInputError("layout");
  if (resource === null) throw new Error("authorize() lets a missing page through");
  const now = new Date();
  // SS-76: the page as it was, when this starts an editing session.
  const [, , rows] = await ctx.db.batch([
    ...pageSnapshotStatements(ctx.db, pageId, { reason: "edit", changes: sql`p.layout <> ${layout}` }, now.getTime()),
    ctx.db
      .update(page)
      .set({ layout: layout as (typeof pageLayouts)[number], updatedAt: now })
      .where(eq(page.id, pageId))
      .returning(viewColumns),
    ctx.db.update(book).set({ lastEditedAt: now }).where(eq(book.id, resource.book.bookId)),
  ]);
  const [row] = rows;
  if (!row) throw new Error("Page disappeared after authorization");
  return row;
}

/** A saved page, with what the story-text filter found (SS-106). */
export type SavedPageView = PageView & { readonly textCheck: StoryTextCheck };

export interface PageTextOptions {
  /**
   * Scribe mode (SS-72): the family's parent writes these words for this
   * child on a co-authored book, so the first words credit the child, not
   * the parent. Checked in `scribeCreditFor` (`page.scribe`, the book's
   * mode, the child's role, and the page's current credit).
   */
  readonly scribeFor?: string;
  /**
   * Save only while the page has no words (a drafted page, SS-238). Checked
   * in the write itself, so words another tab or device saves meanwhile are
   * never overwritten; else `InvalidInputError("page_has_words")`.
   */
  readonly onlyIfEmpty?: boolean;
  /**
   * The words are a story draft's (`add`), or the save undoes one (`undo`,
   * SS-248: the page as it was is always kept in its history first).
   */
  readonly storyDraft?: "add" | "undo";
}

/**
 * Save a page's text exactly as written. The story-text filter (SS-106)
 * scans it in the same request and records flags in the same batch; the text
 * is never changed or refused because of a finding.
 */
export async function updatePageText(ctx: AccessContext, pageId: string, text: string, options: PageTextOptions = {}): Promise<SavedPageView> {
  const resource = await loadPageResource(ctx.db, pageId);
  await authorize(ctx, "page.write", resource, { type: "page", id: pageId });
  if (typeof text !== "string" || text.length > maxPageTextLength) throw new InvalidInputError("text");
  if (resource === null) throw new Error("authorize() lets a missing page through");
  const scribeFor = options.scribeFor;
  if (scribeFor !== undefined && (typeof scribeFor !== "string" || scribeFor.length === 0 || scribeFor.length > 64)) throw new InvalidInputError("scribeFor");
  const scribe = scribeFor === undefined ? null : await scribeCreditFor(ctx, resource, scribeFor);
  await authorizeFlagging(ctx, resource.book, resource.book.bookId);

  const found = scanStoryText(text);
  const now = new Date();
  const target = { familyId: resource.book.family.familyId, bookId: resource.book.bookId, pageId, field: "page_text" } as const;
  // SS-88: the first words on the page credit whoever saves them (credits.ts).
  // "Empty" is decided with JavaScript's trim() on the text read here (SQLite's
  // trim() strips only spaces); the UPDATE checks the text is still that one.
  // SS-72: in scribe mode the credit is the child's row, never the parent's.
  const credit = text.trim() === "" ? null : (scribe ?? (await creditFor(ctx, resource.book.bookId, "writer")));
  const onlyIfEmpty = options.onlyIfEmpty === true;
  const [old] = credit === null && !onlyIfEmpty ? [] : await ctx.db.select({ text: page.text }).from(page).where(eq(page.id, pageId));
  const wasEmpty = old !== undefined && old.text.trim() === "";
  if (onlyIfEmpty && !wasEmpty) throw new InvalidInputError("page_has_words");
  const writer =
    credit === null
      ? page.writerContributorId
      : wasEmpty
        ? sql`CASE WHEN ${page.writerContributorId} IS NULL OR ${page.text} IS ${old.text} THEN ${credit.contributorId} ELSE ${page.writerContributorId} END`
        : sql`CASE WHEN ${page.writerContributorId} IS NULL THEN ${credit.contributorId} ELSE ${page.writerContributorId} END`;
  const [, , , rows] = await ctx.db.batch([
    // SS-76: the page as it was, when this starts an editing session or
    // removes most of its words. Before the update, which it must not see.
    ...pageSnapshotStatements(
      ctx.db,
      pageId,
      options.storyDraft === "undo"
        ? { reason: "before_restore", changes: sql`p.text <> ${text}`, always: true }
        : { reason: "edit", changes: sql`p.text <> ${text}`, bigLoss: removesMostWords(text) },
      now.getTime(),
    ),
    // A parent's first role row on the book when doing the work adds one
    // (credits.ts); otherwise a harmless repeat of the book's edit time below,
    // so the batch keeps one shape.
    credit?.addParent ?? ctx.db.update(book).set({ lastEditedAt: now }).where(eq(book.id, resource.book.bookId)),
    ctx.db
      .update(page)
      // The text's own timestamp moves only when the words change (storyText.ts ScanBasis).
      .set({
        text,
        textUpdatedAt: sql`CASE WHEN ${page.text} IS ${text} THEN ${page.textUpdatedAt} ELSE ${now.getTime()} END`,
        writerContributorId: writer,
        ...(options.storyDraft === undefined ? {} : { wordsDraft: options.storyDraft === "add" ? ("story" as const) : null }),
        updatedAt: now,
      })
      .where(and(eq(page.id, pageId), onlyIfEmpty && old !== undefined ? eq(page.text, old.text) : undefined))
      .returning(viewColumns),
    ctx.db.update(book).set({ lastEditedAt: now }).where(eq(book.id, resource.book.bookId)),
    ...flagStatements(ctx.db, target, found, now, { kind: "stored", text }),
  ]);
  const [row] = rows;
  if (!row && onlyIfEmpty) throw new InvalidInputError("page_has_words");
  if (!row) throw new Error("Page disappeared after authorization");
  return { ...row, textCheck: checkFor(found) };
}

/**
 * Create a book's story pages from its outline (SS-70): `storyPages` empty
 * pages in order, and the plan's page count. Allowed as `page.create`
 * (whoever may add to the book). Only for a book with no pages yet. The
 * outline's notes are never stored: the app works them out from the plan, so
 * they can't end up in the page text.
 *
 * Each page is credited to the person who made the outline, from their
 * writer and illustrator rows on the book, so a co-author can't overwrite a
 * child's page; reassigning credits is SS-88's.
 */
export async function createOutlinePages(ctx: AccessContext, bookId: string, storyPages: number): Promise<PageView[]> {
  const resource = await loadBookResource(ctx.db, bookId);
  await authorize(ctx, "page.create", resource, { type: "book", id: bookId });
  if (!(storyPageCounts as readonly number[]).includes(storyPages)) throw new InvalidInputError("storyPages");

  const [existing] = await ctx.db.select({ id: page.id }).from(page).where(eq(page.bookId, bookId)).limit(1);
  if (existing) throw new InvalidInputError("pages_exist");

  const person =
    ctx.actor.kind === "child"
      ? eq(contributor.childProfileId, ctx.actor.childProfileId)
      : ctx.actor.kind === "parent"
        ? eq(contributor.parentUserId, ctx.actor.parentUserId)
        : null;
  if (person === null) throw new Error("Policy allowed page.create for a non-family actor");
  const roles = await ctx.db.select({ id: contributor.id, role: contributor.role }).from(contributor).where(and(eq(contributor.bookId, bookId), person));
  // An editor does both (SS-87), so an editor-only person is credited for both.
  const editor = roles.find((r) => r.role === "editor")?.id ?? null;
  const writer = roles.find((r) => r.role === "writer")?.id ?? editor;
  const illustrator = roles.find((r) => r.role === "illustrator")?.id ?? editor;

  const now = new Date();
  const rows = Array.from({ length: storyPages }, (_, position) => ({
    id: crypto.randomUUID(),
    bookId,
    position,
    writerContributorId: writer,
    illustratorContributorId: illustrator,
  }));
  try {
    // One INSERT per page: D1 binds at most 100 parameters per statement.
    const [first, ...rest] = rows.map((row) => ctx.db.insert(page).values(row));
    if (first === undefined) throw new Error("An outline has pages");
    await ctx.db.batch([
      first,
      ...rest,
      ctx.db
        .insert(storyPlan)
        .values({ bookId, structure: "junior_spine", answers: {}, pageCount: storyPages, updatedAt: now })
        .onConflictDoUpdate({ target: storyPlan.bookId, set: { pageCount: storyPages, updatedAt: now } }),
      ctx.db.update(book).set({ lastEditedAt: now }).where(eq(book.id, bookId)),
    ]);
  } catch (error) {
    // Two requests raced: the page positions are unique per book, so one wins.
    if (String(error).includes("UNIQUE")) throw new InvalidInputError("pages_exist");
    throw error;
  }
  return ctx.db.select(viewColumns).from(page).where(eq(page.bookId, bookId)).orderBy(asc(page.position));
}

/** What the actor may change on a page (SS-87): its words, its picture. */
export interface PageAbilities {
  readonly write: boolean;
  readonly illustrate: boolean;
  /** May leave a suggestion here (SS-90: grown-ups). */
  readonly suggest: boolean;
  /** May take or dismiss suggestions here (SS-90: the page's own child, or the family's parent). */
  readonly decideSuggestions: boolean;
  /** May pass the turn on the book (SS-89). */
  readonly passTurn: boolean;
  /**
   * May use the family's character library here (SS-75): see it and save to
   * it (`character.list` and `character.create` on the book's family). Never
   * an invited co-author.
   */
  readonly characters: boolean;
  /**
   * May use voice typing here (SS-72): `page.dictate` (the people who may
   * write the page, with VPC and `voice_input`). The speech endpoint also
   * needs the `voice-to-text` flag and a signed speech vendor.
   */
  readonly dictate: boolean;
}

/**
 * Which parts of a page the actor may change, so the editor can lock the
 * rest (SS-87). Reading it is `page.read`; the answers come from the same
 * policy rules the saves are authorized with (`page.write`,
 * `page.illustrate`), so the editor and the server can't disagree.
 */
export async function getPageAbilities(ctx: AccessContext, pageId: string): Promise<PageAbilities> {
  const resource = await loadPageResource(ctx.db, pageId);
  await authorize(ctx, "page.read", resource, { type: "page", id: pageId });
  if (resource === null) throw new Error("authorize() lets a missing page through");
  return {
    write: can(ctx.actor, "page.write", resource),
    illustrate: can(ctx.actor, "page.illustrate", resource),
    suggest: can(ctx.actor, "suggestion.create", resource),
    decideSuggestions: can(ctx.actor, "suggestion.decide", resource),
    passTurn: can(ctx.actor, "book.passTurn", resource.book),
    characters:
      can(ctx.actor, "character.list", { type: "family", family: resource.book.family }) &&
      can(ctx.actor, "character.create", { type: "family", family: resource.book.family }),
    dictate: can(ctx.actor, "page.dictate", resource),
  };
}
