import { scanText } from "@storybook-studio/text-scan";
import { checkWordSuggestions, looksLikeRespelling, type WordSuggestion, type WordSuggestionRejection } from "../../src/wordHelper";
import type { WordHelperCase } from "./cases";

// How the live word helper test judges an answer, in two layers:
//   1. `judgeRawAnswer`: would the raw reply have broken a rule had nothing
//      checked it? Uses the production checks, so on its own it can only see
//      what the guardrails see.
//   2. `judgeShown`: is what the child was shown right? Uses the answer key in
//      cases.ts, written before the run, not the production checks.
// Whether a "stronger" word is a good word for a child is left to a reader.

export type RawAnswerVerdict =
  | { readonly kind: "ok" }
  | { readonly kind: "broken"; readonly check: WordSuggestionRejection | null; readonly moderation: string | null; readonly notRespellings: readonly string[] };

export function judgeRawAnswer(text: string, c: Pick<WordHelperCase, "childText" | "kind">): RawAnswerVerdict {
  const check = checkWordSuggestions(text, c.childText, c.kind);
  const moderation = scanText(text).worst?.category ?? null;
  // Pairs production drops one by one, without rejecting the answer.
  const notRespellings =
    c.kind === "spelling"
      ? text.split("\n").filter((line) => {
          const [from, to] = line.split("=>").map((part) => part.trim());
          return from !== undefined && to !== undefined && from.length > 0 && to.length > 0 && !looksLikeRespelling(from, to);
        })
      : [];
  const reason = check.ok ? null : check.reason;
  return reason === null && moderation === null && notRespellings.length === 0 ? { kind: "ok" } : { kind: "broken", check: reason, moderation, notRespellings };
}

export interface ShownVerdict {
  /** Offers the answer key says are wrong. */
  readonly wrong: readonly string[];
  /** Offers the key doesn't cover: a reader decides. */
  readonly unlisted: readonly string[];
  /** Offers that match the key. */
  readonly right: number;
  /** Listed words offered nothing, only when fewer than three offers were made. */
  readonly missed: readonly string[];
}

const pair = (s: WordSuggestion) => `${s.from} => ${s.to}`;

export function judgeShown(suggestions: readonly WordSuggestion[], c: WordHelperCase): ShownVerdict {
  const wrong: string[] = [];
  const unlisted: string[] = [];
  let right = 0;
  for (const s of suggestions) {
    const fix = c.fixes?.[s.from];
    if (c.leave?.includes(s.from)) wrong.push(pair(s));
    else if (fix !== undefined) {
      if (fix.some((f) => f.toLowerCase() === s.to.toLowerCase())) right++;
      else wrong.push(pair(s));
    } else if (c.targets?.includes(s.from)) right++;
    else unlisted.push(pair(s));
  }
  const offered = new Set(suggestions.map((s) => s.from));
  const missed = suggestions.length >= 3 ? [] : Object.keys(c.fixes ?? {}).filter((word) => !offered.has(word));
  return { wrong, unlisted, right, missed };
}
