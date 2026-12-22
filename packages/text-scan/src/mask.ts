import { scanText } from "./scan";

// Taking personal information out of a copy that leaves the family (SS-103,
// interim legal positions SS-111: "a hit masks the text in the public copy").
// The detectors say whether a text holds personal information, not where, so
// this works a sentence at a time: a sentence with a finding goes whole. That
// never leaves half an address or a loose last name behind. If anything is
// still found once the sentences are put back together (a phone number split
// over two), the whole text goes. The family's own copy is never touched.

/** What stands in for a sentence that held personal information. */
export const maskedText = "(private)";

function holdsPersonalInfo(text: string): boolean {
  return scanText(text).findings.some((finding) => finding.category === "personal_info");
}

/** The text in pieces that join back to it exactly: each ends after a line break, or after ".", "!" or "?" and the space behind it. */
function sentences(text: string): string[] {
  const pieces: string[] = [];
  let start = 0;
  let ended = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    const space = ch.trim() === "";
    if (ch === "\n" || (space && ended)) {
      pieces.push(text.slice(start, i + 1));
      start = i + 1;
      ended = false;
    } else if (!space) {
      // A closing quote or bracket after the full stop still ends the sentence.
      ended = ".!?…".includes(ch) || (ended && "\"'”’)]".includes(ch));
    }
  }
  if (start < text.length) pieces.push(text.slice(start));
  return pieces;
}

/**
 * `text` with every sentence that holds personal information replaced by
 * `maskedText`. The result never has a personal-information finding. Throws
 * the scanner's RangeError for text over `maxScannedTextLength`.
 */
export function maskPersonalInfo(text: string): string {
  if (!holdsPersonalInfo(text)) return text;
  const masked = sentences(text)
    .map((piece) => {
      if (!holdsPersonalInfo(piece)) return piece;
      const end = piece.trimEnd().length;
      return `${maskedText}${piece.slice(end)}`;
    })
    .join("");
  return holdsPersonalInfo(masked) ? maskedText : masked;
}
