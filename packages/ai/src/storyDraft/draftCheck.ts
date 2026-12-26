import { checkPageDraft } from "../pageDraft/draftCheck";

// The check on a parent-mode story draft (SS-238): one numbered line for each
// page asked for, in order, and nothing else. Each line then passes the same
// check as a single page draft (SS-235); one that doesn't is dropped on its
// own, and that page stays the parent's to write. Moderation is separate.
//
// Pure and linear: no regexes over the whole text, so nothing can backtrack.

export const storyDraftRejections = ["wrong_count", "not_numbered", "too_few"] as const;
export type StoryDraftRejection = (typeof storyDraftRejections)[number];

export interface DraftedPage {
  /** From 0. */
  readonly position: number;
  readonly words: string;
}

export type StoryDraftCheck = { readonly ok: true; readonly pages: readonly DraftedPage[] } | { readonly ok: false; readonly reason: StoryDraftRejection };

/** At least this share of the pages asked for must have usable words, else the answer is asked for again. */
const minimumShare = 0.75;

/**
 * Check one model answer for the pages at `positions` (from 0, in order). Lines are
 * "P8: ...", not "8. ...": moderation reads "8. Then close" as a street address.
 */
export function checkStoryDraft(answer: string, positions: readonly number[]): StoryDraftCheck {
  const lines = answer
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line !== "");
  if (lines.length !== positions.length) return { ok: false, reason: "wrong_count" };
  const pages: DraftedPage[] = [];
  const seen = new Set<string>();
  for (const [i, position] of positions.entries()) {
    const line = lines[i] ?? "";
    const label = `P${position + 1}:`;
    if (!line.startsWith(label)) return { ok: false, reason: "not_numbered" };
    const check = checkPageDraft(line.slice(label.length).trim(), "");
    if (!check.ok || seen.has(check.draft)) continue;
    seen.add(check.draft);
    pages.push({ position, words: check.draft });
  }
  if (pages.length === 0 || pages.length < positions.length * minimumShare) return { ok: false, reason: "too_few" };
  return { ok: true, pages };
}
