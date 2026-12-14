/**
 * Whether to refuse an edit because the text would no longer fit its box.
 * An edit is refused when the text ends up taller than the box and taller
 * than it was before. So any edit that makes overflowing text grow is
 * refused (typing, pasting, a new line, or a replacement with wider
 * letters), while deleting always works: a child who switched to a smaller
 * layout can shorten the text to fit.
 */
export function blocksEdit(input: {
  /** Height of the text box, in px. */
  readonly boxHeight: number;
  /** Height of the text before the edit, in px. */
  readonly previousHeight: number;
  /** Height of the text after the edit, in px. */
  readonly height: number;
}): boolean {
  return !fitsHeight(input.height, input.boxHeight) && input.height > input.previousHeight;
}

/** Whether content of `contentHeight` px fits a box `boxHeight` px tall (a pixel of slack for rounding). */
export function fitsHeight(contentHeight: number, boxHeight: number): boolean {
  return contentHeight <= boxHeight + 1;
}
