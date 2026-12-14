import { maxSeverity, type ModerationSeverity, type TextModerationCategory } from "./categories";
import { normalizeText, spacedLetterRuns, tokenize, wordTokens } from "./normalize";
import { findPersonalInfo } from "./personalInfo";
import { findInSpacedRuns, findSplitWords, findUnsafeWords, type Finding } from "./unsafeContent";

// The local text checks (SS-159): personal information and the word list,
// with no vendor involved. Used by the AI text moderator on every AI text
// output, and by the story-text filters on a child's own words (SS-106,
// packages/db storyText.ts), which are the whole abuse check for a child
// with AI set to Off (SS-109: keyword-only).

/** Longest text the local checks accept. Longer text is refused, not truncated, so nothing goes unchecked. */
export const maxScannedTextLength = 20_000;

export interface TextScan {
  readonly findings: readonly Finding[];
  /** The most severe finding's category and severity, or null when nothing was found. */
  readonly worst: { readonly category: TextModerationCategory; readonly severity: ModerationSeverity } | null;
}

const categoryOrder: readonly TextModerationCategory[] = [
  "self_harm",
  "sexual_content",
  "grooming",
  "personal_info",
  "hate",
  "violence",
  "dangerous_activity",
  "profanity",
];

/**
 * Scan `text` with the local checks. Throws a RangeError for text longer
 * than `maxScannedTextLength`; callers treat that as "couldn't check" and
 * withhold.
 */
export function scanText(text: string): TextScan {
  if (text.length > maxScannedTextLength) throw new RangeError("Text too long to moderate");
  const normalized = normalizeText(text);
  const tokens = tokenize(normalized);
  const lowerWords = tokens.map((t) => t.lower);
  const words = wordTokens(tokens);
  const findings = [
    ...findPersonalInfo(normalized, tokens, lowerWords),
    ...findUnsafeWords(words),
    ...findSplitWords(words),
    ...findInSpacedRuns(spacedLetterRuns(tokens)),
  ];
  return { findings, worst: worstOf(findings) };
}

function worstOf(findings: readonly Finding[]): TextScan["worst"] {
  let worst: Finding | null = null;
  for (const f of findings) {
    if (worst === null) {
      worst = f;
      continue;
    }
    const severity = maxSeverity(worst.severity, f.severity);
    if (severity !== worst.severity) worst = f;
    else if (severity === f.severity && categoryOrder.indexOf(f.category) < categoryOrder.indexOf(worst.category)) worst = f;
  }
  return worst === null ? null : { category: worst.category, severity: worst.severity };
}
