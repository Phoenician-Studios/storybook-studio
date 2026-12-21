import { aiLevelAllows, aiOutputLabel, readAloudProvider } from "@storybook-studio/ai";
import type { TrimId } from "@storybook-studio/book-layout";
import {
  AccessDeniedError,
  getAiLevelForPage,
  getBookForReading,
  listReadAloudPages,
  type AccessContext,
  type BookForReading,
  type MediaContext,
} from "@storybook-studio/db/access";
import type { FlipbookPageView } from "@/components/preview/flipbookTypes";
import type { ReadAloudView } from "@/components/viewer/BookReader";
import { aiHelperOpenFor } from "@/lib/ai/server";
import { loadFlipbookView } from "@/lib/preview/flipbookView";

// Server-only: what the web flipbook viewer (SS-102, docs/flipbook-viewer.md)
// shows of a book, read as the session actor through the policy layer.
//
// Approved books only: `getBookForReading` (book.read) says whether the book
// is approved or printed. The pages are loaded only then, and the status is
// read again afterwards: if the book changed meanwhile (any change sends an
// approved book back to review and bumps its content revision), nothing is
// shown. So the viewer never shows pages a parent hasn't approved. It shows
// the "Original art" spread (SS-131) when the parent chose it at approval, as
// the printed book has it.

/** The viewer shows the hardcover's pages until checkout stores a format (as the flipbook preview does). */
export const viewerTrim: TrimId = "hardcover_8_5x8_5";

export type BookViewerView =
  | { readonly state: "not_approved"; readonly title: string; readonly status: BookForReading["status"] }
  | {
      readonly state: "ready";
      readonly title: string;
      readonly trim: TrimId;
      readonly pages: readonly FlipbookPageView[];
      readonly picturesExpireInMs: number | null;
      readonly readAloud: ReadAloudView | null;
    };

export async function loadBookViewerView(access: AccessContext, media: MediaContext, bookId: string): Promise<BookViewerView> {
  const before = await getBookForReading(access, bookId);
  const waiting = (book: BookForReading): BookViewerView => ({ state: "not_approved", title: book.title, status: book.status });
  if (!before.approved) return waiting(before);

  const flipbook = await loadFlipbookView(access, media, bookId, viewerTrim, { originalArt: before.originalArtSpread });
  const readAloud = await loadReadAloud(access, bookId, flipbook.pages);

  const after = await getBookForReading(access, bookId);
  if (!after.approved || after.contentRevision !== before.contentRevision || after.originalArtSpread !== before.originalArtSpread) return waiting(after);
  return {
    state: "ready",
    title: after.title,
    trim: viewerTrim,
    pages: withoutPaddingPages(flipbook.pages),
    picturesExpireInMs: flipbook.picturesExpireInMs,
    readAloud,
  };
}

/** The press's blank padding pages at the end aren't part of the story on a screen (the PDF leaves them out too, SS-104). */
export function withoutPaddingPages(pages: readonly FlipbookPageView[]): readonly FlipbookPageView[] {
  let end = pages.length;
  while (end > 0 && pages[end - 1]?.kind === "blank") end--;
  return pages.slice(0, end);
}

/**
 * Whether the viewer offers "Hear page N", and on which pages. Only to
 * someone the policy would let make the read-aloud call on a page (may change
 * it, VPC, the family's `ai_features` consent; never a staff view), at an AI
 * level that allows read-aloud (the lowest level of every child on the page
 * and in the book, from D1), and only while read-aloud is switched on for the
 * book's family: the speech vendor signed and allowlisted, the `ai-helpers`
 * kill switch and the `ai-read-aloud` flag on. Today no speech vendor is
 * signed, so it is never offered. This only hides the buttons: the read-back
 * endpoint and the AI client check all of it again on every tap.
 */
async function loadReadAloud(access: AccessContext, bookId: string, pages: readonly FlipbookPageView[]): Promise<ReadAloudView | null> {
  const allowed = new Set(await listReadAloudPages(access, bookId));
  const withWords = pages.flatMap((p) => (p.kind === "story" && p.text.trim() !== "" && allowed.has(p.pageId) ? [p.pageId] : []));
  const pageIds = [...new Set(withWords)];
  const first = pageIds[0];
  if (first === undefined) return null;

  try {
    const { aiLevel, scope } = await getAiLevelForPage(access, { pageId: first });
    // Switched off (today: always) is the common answer, so it is asked before the other pages' levels.
    if (!(await aiHelperOpenFor("read_aloud", readAloudProvider, scope.familyId))) return null;
    // The level can differ from page to page (it counts the children credited on each page).
    const open = aiLevelAllows(aiLevel, "read_aloud") ? [first] : [];
    for (const pageId of pageIds.slice(1)) {
      if (aiLevelAllows((await getAiLevelForPage(access, { pageId })).aiLevel, "read_aloud")) open.push(pageId);
    }
    if (open.length === 0) return null;
    const { text, kidText } = aiOutputLabel("read_aloud");
    return { label: { text, kidText }, pageIds: open };
  } catch (error) {
    // No consent for AI helpers, or no AI here for this person: not offered.
    if (error instanceof AccessDeniedError) return null;
    throw error;
  }
}
