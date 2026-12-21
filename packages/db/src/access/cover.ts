import { asc, eq, sql } from "drizzle-orm";
import type { AnySQLiteColumn } from "drizzle-orm/sqlite-core";
import { z } from "zod";
import type { ThemeId } from "@storybook-studio/book-layout";
import { asset, book, cover, page, theme, type pageLayouts } from "../schema";
import { authorize } from "./authorize";
import { themeIdFrom } from "./bookTheme";
import type { AccessContext } from "./context";
import { InvalidInputError } from "./errors";
import { loadBookResource } from "./loaders";
import { originalArtDrawings, shownPictures } from "./shownPictures";
import { authorizeFlagging, checkFor, flagStatements, scanStoryText, type StoryTextCheck, type StoryTextField } from "./storyText";

// The cover's words (product plan §3.4): the cover title, the back-cover
// blurb and the dedication the family writes freely. Saved exactly as
// written; the story-text filter (SS-106) scans each field in the same batch.
// The theme is saved in ./bookTheme.ts and read here for the designer.

export const maxCoverTitleLength = 120;
export const maxBackBlurbLength = 600;
export const maxDedicationLength = 300;

const inputSchema = z
  .object({
    title: z.string().max(maxCoverTitleLength).optional(),
    backBlurb: z.string().max(maxBackBlurbLength).nullable().optional(),
    dedication: z.string().max(maxDedicationLength).nullable().optional(),
  })
  .strict()
  .refine((v) => v.title !== undefined || v.backBlurb !== undefined || v.dedication !== undefined);

/** The fields to change. Leave one out to keep it; null clears the blurb or the dedication. */
export interface CoverTextChange {
  readonly title?: string;
  readonly backBlurb?: string | null;
  readonly dedication?: string | null;
}

export interface CoverTextView {
  readonly bookId: string;
  readonly title: string;
  readonly backBlurb: string | null;
  readonly dedication: string | null;
  readonly textCheck: StoryTextCheck;
}

/**
 * Save the cover title, back-cover blurb and dedication (creating the cover
 * row if the book has none). Authorized as `book.update`, the same people as
 * renaming the book.
 */
export async function updateCoverText(ctx: AccessContext, bookId: string, change: CoverTextChange): Promise<CoverTextView> {
  const resource = await loadBookResource(ctx.db, bookId);
  await authorize(ctx, "book.update", resource, { type: "book", id: bookId });
  const parsed = inputSchema.safeParse(change);
  if (!parsed.success) throw new InvalidInputError(String(parsed.error.issues[0]?.path[0] ?? "cover"));
  if (resource === null) throw new Error("authorize() lets a missing book through");
  await authorizeFlagging(ctx, resource, bookId);

  const { title, backBlurb, dedication } = parsed.data;
  const now = new Date();
  const scanned: [StoryTextField, string | null | undefined][] = [
    ["cover_title", title],
    ["back_blurb", backBlurb],
    ["dedication", dedication],
  ];
  let personalInfo = false;
  const flags = scanned.flatMap(([field, text]) => {
    if (text === undefined) return [];
    const found = scanStoryText(text ?? "");
    personalInfo ||= checkFor(found).personalInfo;
    return flagStatements(ctx.db, { familyId: resource.family.familyId, bookId, pageId: null, field }, found, now, { kind: "stored", text: text ?? "" });
  });

  // Each field's text timestamp moves only when its value changes, so a
  // reviewer's decision on one field survives saves of the others and saves
  // that resend it unchanged (storyText.ts ScanBasis).
  const at = now.getTime();
  const changedAt = (column: AnySQLiteColumn, value: string | null, stamp: AnySQLiteColumn) =>
    sql`CASE WHEN ${column} IS ${value} THEN ${stamp} ELSE ${at} END`;
  const values = {
    ...(title !== undefined && { title, titleUpdatedAt: now }),
    ...(backBlurb !== undefined && { backBlurb, backBlurbUpdatedAt: now }),
    ...(dedication !== undefined && { dedication, dedicationUpdatedAt: now }),
    updatedAt: now,
  };
  const set = {
    ...(title !== undefined && { title, titleUpdatedAt: changedAt(cover.title, title, cover.titleUpdatedAt) }),
    ...(backBlurb !== undefined && { backBlurb, backBlurbUpdatedAt: changedAt(cover.backBlurb, backBlurb, cover.backBlurbUpdatedAt) }),
    ...(dedication !== undefined && { dedication, dedicationUpdatedAt: changedAt(cover.dedication, dedication, cover.dedicationUpdatedAt) }),
    updatedAt: now,
  };
  const [rows] = await ctx.db.batch([
    ctx.db
      .insert(cover)
      .values({ bookId, ...values })
      .onConflictDoUpdate({ target: cover.bookId, set })
      .returning({ bookId: cover.bookId, title: cover.title, backBlurb: cover.backBlurb, dedication: cover.dedication }),
    ctx.db.update(book).set({ lastEditedAt: now }).where(eq(book.id, bookId)),
    ...flags,
  ]);
  const [row] = rows;
  if (!row) throw new Error("Cover upsert returned nothing");
  return { ...row, textCheck: { personalInfo } };
}

export interface CoverView {
  readonly bookId: string;
  /** The cover title as written; the book's own title until the cover is saved once. */
  readonly title: string;
  /**
   * The book's own title. Print uses it when the cover title is empty
   * (printRender.ts: `cover.title || book.title`), so the designer previews the same.
   */
  readonly bookTitle: string;
  readonly backBlurb: string | null;
  readonly dedication: string | null;
  /**
   * Each story page's layout, in order: the cover designer plans the printed
   * interior from them (`planInterior`, a spread prints as two pages) for the
   * spine width, as the print renderer does (SS-91).
   */
  readonly pageLayouts: readonly (typeof pageLayouts)[number][];
  /**
   * How many drawings the "Original art" spread holds (SS-131), for the same
   * plan: the pages print would put in it when the grown-up chose it at the
   * last approval, else 0. A count only, never the drawings (SS-201).
   */
  readonly originalArtCount: number;
  /** The book's theme (SS-200, `setBookTheme`): the default until one is picked, as print reads it. */
  readonly themeId: ThemeId;
}

/**
 * The cover's words and the book's page layouts, for the cover designer
 * (SS-91), with the size of the "Original art" spread (SS-201) so the spine
 * matches print. Authorized as `book.read`. Never returns the author image.
 */
export async function getCover(ctx: AccessContext, bookId: string): Promise<CoverView> {
  const resource = await loadBookResource(ctx.db, bookId);
  await authorize(ctx, "book.read", resource, { type: "book", id: bookId });
  const [rows, bookRows, pageRows, themeRows] = await ctx.db.batch([
    ctx.db
      .select({ title: cover.title, backBlurb: cover.backBlurb, dedication: cover.dedication })
      .from(cover)
      .where(eq(cover.bookId, bookId)),
    ctx.db.select({ title: book.title, originalArtSpread: book.originalArtSpread }).from(book).where(eq(book.id, bookId)),
    ctx.db
      .select({ id: page.id, layout: page.layout, drawingAssetId: page.drawingAssetId, drawingKey: asset.r2Key, drawingType: asset.contentType })
      .from(page)
      .leftJoin(asset, eq(asset.id, page.drawingAssetId))
      .where(eq(page.bookId, bookId))
      .orderBy(asc(page.position)),
    ctx.db.select({ paletteKey: theme.paletteKey }).from(theme).where(eq(theme.bookId, bookId)),
  ]);
  const row = rows[0];
  // The spread's pages by print's rule (printRender.ts), looked up only when it was chosen.
  const originalArtCount = bookRows[0]?.originalArtSpread === true ? originalArtDrawings(pageRows, await shownPictures(ctx.db, pageRows)).length : 0;
  return {
    bookId,
    title: row ? row.title : (bookRows[0]?.title ?? ""),
    bookTitle: bookRows[0]?.title ?? "",
    backBlurb: row?.backBlurb ?? null,
    dedication: row?.dedication ?? null,
    pageLayouts: pageRows.map((p) => p.layout),
    originalArtCount,
    themeId: themeIdFrom(themeRows[0]?.paletteKey),
  };
}
