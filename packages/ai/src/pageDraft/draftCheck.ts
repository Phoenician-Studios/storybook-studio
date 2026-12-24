import { pageIdeasNoAnswer } from "../pageIdeas";
import { namesPages } from "../parentWritingHelp/suggestionCheck";

// The check on a parent-mode page draft (SS-235): one page's words and
// nothing else. Product plan §1 ("no 'generate a book from a prompt'"): the
// bounds keep any one answer a single short page. Moderation is separate.
//
// Pure and linear: no regexes over the whole text, so nothing can backtrack.

export const pageDraftRejections = ["no_answer", "too_long", "pages", "formatting", "repeats"] as const;
export type PageDraftRejection = (typeof pageDraftRejections)[number];

export type PageDraftCheck = { readonly ok: true; readonly draft: string } | { readonly ok: false; readonly reason: PageDraftRejection };

/** The longest draft we show: one picture-book page. */
export const maxPageDraftLength = 600;
export const maxPageDraftWords = 90;

const lineMarkers = ["- ", "* ", "#", ">", "•"] as const;

/** Check one model answer. `pageWords` are the words already on the page, which a draft must not hand back. */
export function checkPageDraft(answer: string, pageWords: string): PageDraftCheck {
  const lines = answer
    .split("\n")
    .map((line) => line.trim().split(/\s+/u).join(" "))
    .filter((line) => line !== "");
  const draft = lines.join("\n");
  if (draft === "" || draft === pageIdeasNoAnswer) return { ok: false, reason: "no_answer" };
  if (draft.length > maxPageDraftLength || draft.split(/\s/u).length > maxPageDraftWords) return { ok: false, reason: "too_long" };
  if (namesPages(draft)) return { ok: false, reason: "pages" };
  if (draft.includes("**") || draft.includes("‹") || draft.includes("<") || lines.some((line) => lineMarkers.some((marker) => line.startsWith(marker)))) return { ok: false, reason: "formatting" };
  const already = pageWords.trim().split(/\s+/u).join(" ");
  if (already !== "" && draft.split("\n").join(" ").startsWith(already)) return { ok: false, reason: "repeats" };
  return { ok: true, draft };
}
