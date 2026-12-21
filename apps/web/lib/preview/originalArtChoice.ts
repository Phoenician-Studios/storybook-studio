// The "Original art" spread (SS-131, docs/approval.md): whether a screen shows
// or checks the book with it. The grown-up's choice is stored at approval;
// while they decide, the print checks and the flipbook preview take it from
// the page's address instead (`?art=1` to add it, `?art=0` to leave it out).

/** `?art=` from the page's address if it says yes or no, else the choice stored at the last approval. */
export function originalArtChoice(param: unknown, stored: boolean): boolean {
  if (param === "1") return true;
  if (param === "0") return false;
  return stored;
}

/** "Page 2", "Pages 2 and 5", "Pages 2, 5 and 7": the pages the spread would show. */
export function originalArtPagesText(pages: readonly number[]): string {
  if (pages.length === 1) return `Page ${pages[0]}`;
  const last = pages[pages.length - 1];
  return `Pages ${pages.slice(0, -1).join(", ")} and ${last}`;
}
