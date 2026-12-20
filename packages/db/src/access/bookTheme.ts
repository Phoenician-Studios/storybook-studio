import { isThemeId, themeIds, themes, type ThemeId } from "@storybook-studio/book-layout";
import { eq } from "drizzle-orm";
import { book, theme } from "../schema";
import { authorize } from "./authorize";
import type { AccessContext } from "./context";
import { InvalidInputError } from "./errors";
import { loadBookResource } from "./loaders";

// The book's theme (product plan §3.4, SS-200): one of the print-safe themes
// in packages/book-layout, picked in the cover designer. Stored by ID in
// `theme.palette_key`, which the print job reads (printRender.ts); `font_key`
// and `border_key` hold the theme's text font and border alongside it. Only
// the ID is stored, nothing about the family. A change sends an approved book
// back to review (the content-revision triggers, docs/approval.md).

/** The theme a book prints in when none was picked: the first in the catalog, as the print job does. */
export const defaultThemeId: ThemeId = themeIds[0];

export interface BookThemeView {
  readonly bookId: string;
  readonly themeId: ThemeId;
}

/** A stored palette key as a theme ID: the default when there is none or it's no longer in the catalog (as the print job reads it). */
export function themeIdFrom(paletteKey: string | null | undefined): ThemeId {
  return isThemeId(paletteKey) ? paletteKey : defaultThemeId;
}

/**
 * Set the book's theme. Authorized as `book.update`, the same people as the
 * cover's words. Picking the theme the book already prints in writes nothing,
 * so it doesn't send an approved book back to review.
 */
export async function setBookTheme(ctx: AccessContext, bookId: string, themeId: string): Promise<BookThemeView> {
  const resource = await loadBookResource(ctx.db, bookId);
  await authorize(ctx, "book.update", resource, { type: "book", id: bookId });
  if (!isThemeId(themeId)) throw new InvalidInputError("theme");

  const chosen = themes[themeId];
  const keys = { fontKey: chosen.textFont, paletteKey: chosen.id, borderKey: chosen.border };
  const [current] = await ctx.db
    .select({ fontKey: theme.fontKey, paletteKey: theme.paletteKey, borderKey: theme.borderKey })
    .from(theme)
    .where(eq(theme.bookId, bookId));
  const unchanged = current
    ? current.fontKey === keys.fontKey && current.paletteKey === keys.paletteKey && current.borderKey === keys.borderKey
    : themeId === defaultThemeId;
  if (unchanged) return { bookId, themeId };

  const now = new Date();
  await ctx.db.batch([
    ctx.db
      .insert(theme)
      .values({ bookId, ...keys })
      .onConflictDoUpdate({ target: theme.bookId, set: { ...keys, updatedAt: now } }),
    ctx.db.update(book).set({ lastEditedAt: now }).where(eq(book.id, bookId)),
  ]);
  return { bookId, themeId };
}
