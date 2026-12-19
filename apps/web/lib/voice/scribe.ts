// Scribe mode's view of the page's credit (SS-72), kept in step with each
// save in the browser, so "Writing for a child" never offers a choice the
// server would refuse (Codex, PR #92). The server decides the credit
// (packages/db `scribeCreditFor`): the page's first words credit whoever they
// were written for, and after that the words stay credited to that person.

export interface ScribeChild {
  readonly childProfileId: string;
  readonly nickname: string;
}

export interface ScribeCredit {
  /** The page has words now. */
  readonly hasWords: boolean;
  /** The child the words are credited to, if any. */
  readonly creditedChild: string | null;
  /** The words are a grown-up's: scribing is refused until the page is reassigned. */
  readonly lockedToOther: boolean;
}

/** The children the parent can write for now: any while the page is empty, else only the child its words are credited to. */
export function scribeChoices(children: readonly ScribeChild[], credit: ScribeCredit): readonly ScribeChild[] {
  if (credit.lockedToOther) return [];
  if (!credit.hasWords || credit.creditedChild === null) return children;
  return children.filter((c) => c.childProfileId === credit.creditedChild);
}

/**
 * The credit after a save of `text` landed, written for `scribing` (a child)
 * or the parent's own (null). Emptying the page frees its credit for the next
 * first words; first words (or words nobody is credited with yet) credit who
 * they were for; later saves change nothing.
 */
export function creditAfterSave(credit: ScribeCredit, text: string, scribing: string | null): ScribeCredit {
  if (text.trim() === "") return { hasWords: false, creditedChild: credit.creditedChild, lockedToOther: false };
  // Words with a credit keep it; uncredited words (no writer yet) are credited by this save, like first words.
  if (credit.hasWords && (credit.creditedChild !== null || credit.lockedToOther)) return credit;
  return { hasWords: true, creditedChild: scribing, lockedToOther: scribing === null };
}
