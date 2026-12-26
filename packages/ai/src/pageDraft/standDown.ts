import { parentStandDownReason, type WritingHelpStandDownReason } from "../parentWritingHelp/help";
import { shouldStandDown } from "../standDown";

/**
 * Why a draft makes no call on these words, or null to go ahead. A
 * parent-written book is held to the parent's bar and says which it was
 * (SS-80, SS-211). Any other book may hold a child's words (SS-240): the
 * children's bar, as Story Coach and page ideas, and one reason that doesn't
 * point at the wording.
 */
export type DraftStandDownReason = WritingHelpStandDownReason | "check_words";

export function draftStandDownReason(words: string, parentMode: boolean): DraftStandDownReason | null {
  if (parentMode) return parentStandDownReason(words);
  return shouldStandDown(words) ? "check_words" : null;
}
