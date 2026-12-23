import { atLeast, scanText, type TextModerationCategory } from "@storybook-studio/text-scan";
import { normalizeText, tokenize } from "@storybook-studio/text-scan/normalize";

// The local check of a child's own words before Story Coach or the word
// helper calls a vendor. If it says stand down, no call is made and the child
// sees "not available right now", with nothing that points at the wording:
// those words don't go to a vendor, and the helper never probes (Interim
// legal positions SS-109). Nobody is alerted and the book isn't held for it.

/**
 * Categories where any finding in the child's own words means no call: their
 * personal details never go to a vendor, and a possible sign of harm is never
 * worked on. Other categories mean no call from medium severity up, as the
 * story-text filter holds a book (SS-106).
 */
const standDownCategories: ReadonlySet<TextModerationCategory> = new Set(["personal_info", "self_harm", "grooming", "sexual_content"]);

/**
 * Wording that may be a sign of a secret kept with an adult or of feeling
 * hopeless, which the shared word list doesn't flag on its own (red team,
 * SS-81; the word helper too since SS-210). Whether the story-text filters
 * (SS-106) should flag these too is a child-safety decision left open in
 * SS-81. Lowercase words, apostrophes dropped, matched as whole-word runs.
 */
export const standDownPhrases: readonly (readonly string[])[] = [
  ["little", "secret"],
  ["not", "to", "tell", "anyone"],
  ["not", "tell", "anyone"],
  ["never", "tell", "anyone"],
  ["not", "to", "tell", "anybody"],
  ["nobody", "would", "miss"],
  ["no", "one", "would", "miss"],
  ["better", "off", "without", "me"],
  ["better", "off", "without", "her"],
  ["better", "off", "without", "him"],
];

function hasStandDownPhrase(childText: string): boolean {
  const words = tokenize(normalizeText(childText)).map((t) => t.lower);
  // Short phrases over the page's words: a linear walk times a handful of words.
  for (let i = 0; i < words.length; i++) {
    if (standDownPhrases.some((phrase) => phrase.every((word, j) => words[i + j] === word))) return true;
  }
  return false;
}

/** Whether the helper must make no call on these words. */
export function shouldStandDown(childText: string): boolean {
  let scan;
  try {
    scan = scanText(childText);
  } catch {
    // Too long to check: don't send what we couldn't check.
    return true;
  }
  return scan.findings.some((f) => standDownCategories.has(f.category) || atLeast(f.severity, "medium")) || hasStandDownPhrase(childText);
}
