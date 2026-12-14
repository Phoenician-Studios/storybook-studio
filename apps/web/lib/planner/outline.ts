import type { StoryPageCount } from "@storybook-studio/book-layout";
import { answerLabel } from "./junior-cards";
import { juniorSteps, type JuniorStep, type StoryPlan } from "./story-plan";

/**
 * Turns a story plan into a page outline (SS-70, product plan §3.1): the
 * plan's beats spread across 12, 16 or 24 story pages as notes for the child.
 * Notes are prompts we wrote, with the child's own answer in them; they are
 * never page text and never generated. The editor shows a page's note next
 * to the page, and the child writes the words.
 */

export interface OutlinePage {
  /** 0-based story page. */
  readonly position: number;
  readonly beat: JuniorStep;
  /** The first page of a beat starts it; the others keep it going. */
  readonly startsBeat: boolean;
  readonly note: string;
}

/** Share of the story each beat gets, in twelfths: the fix gets the most room, the ending the least. */
const beatWeights: Readonly<Record<JuniorStep, number>> = { hero: 2, place: 2, problem: 3, fix: 4, ending: 1 };

/** Pages per beat for a story length, by largest remainder so they always add up. */
export function pagesPerBeat(storyPages: StoryPageCount): Readonly<Record<JuniorStep, number>> {
  const total = juniorSteps.reduce((sum, step) => sum + beatWeights[step], 0);
  const exact = juniorSteps.map((step) => ({ step, share: (beatWeights[step] * storyPages) / total }));
  const counts = new Map(exact.map(({ step, share }) => [step, Math.floor(share)]));
  let left = storyPages - [...counts.values()].reduce((a, b) => a + b, 0);
  // Earlier beats win ties: the story order breaks them.
  for (const { step } of [...exact].sort((a, b) => (b.share % 1) - (a.share % 1))) {
    if (left === 0) break;
    counts.set(step, (counts.get(step) ?? 0) + 1);
    left--;
  }
  return Object.fromEntries(juniorSteps.map((s) => [s, counts.get(s) ?? 0])) as Record<JuniorStep, number>;
}

const startNotes: Readonly<Record<JuniorStep, (answer: string | undefined) => string>> = {
  hero: (a) => (a ? `Meet your hero: ${a}. Who are they?` : "Meet your hero. Who are they?"),
  place: (a) => (a ? `Show where it happens: ${a}.` : "Show where it happens."),
  problem: (a) => (a ? `Something goes wrong: ${a}.` : "Something goes wrong."),
  fix: (a) => (a ? `How it gets fixed: ${a}.` : "How does it get fixed?"),
  ending: (a) => (a ? `The ending: ${a}.` : "How does it end?"),
};

const moreNotes: Readonly<Record<JuniorStep, string>> = {
  hero: "What does your hero like to do?",
  place: "What can your hero see, hear or smell there?",
  problem: "What happens next? Does it get worse?",
  fix: "What does your hero try? Does it work?",
  ending: "How does everyone feel now?",
};

/** The outline for a plan: one note per story page. */
export function planToOutline(plan: StoryPlan, storyPages: StoryPageCount): OutlinePage[] {
  const perBeat = pagesPerBeat(storyPages);
  const pages: OutlinePage[] = [];
  for (const beat of juniorSteps) {
    const answer = answerLabel(beat, plan.answers[beat]);
    for (let i = 0; i < perBeat[beat]; i++) {
      pages.push({ position: pages.length, beat, startsBeat: i === 0, note: i === 0 ? startNotes[beat](answer) : moreNotes[beat] });
    }
  }
  return pages;
}
