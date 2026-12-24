import type { StoryPageCount } from "@storybook-studio/book-layout";
import { boardColumns, columnNames, type BoardColumn, type BoardPlan } from "./explorer-plan";
import { answerLabel, cardFor } from "./junior-cards";
import { boardPrompts } from "./parent-plan";
import type { PlannerPlan } from "./plans";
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
  /** The plan's part this page belongs to: a Junior card, or an Explorer board column. */
  readonly beat: JuniorStep | BoardColumn;
  /** The part's name, as the planner shows it ("Hero", "Middle"). */
  readonly label: string;
  /** The first page of a beat starts it; the others keep it going. */
  readonly startsBeat: boolean;
  readonly note: string;
}

/** Share of the story each beat gets, in twelfths: the fix gets the most room, the ending the least. */
const beatWeights: Readonly<Record<JuniorStep, number>> = { hero: 2, place: 2, problem: 3, fix: 4, ending: 1 };

/** Share of the story each Explorer column gets: the middle gets half. */
const columnWeights: Readonly<Record<BoardColumn, number>> = { beginning: 1, middle: 2, end: 1 };

/** Split pages by weight, by largest remainder so they always add up. Earlier parts win ties. */
function split<K extends string>(keys: readonly K[], weights: Readonly<Record<K, number>>, pages: number): Readonly<Record<K, number>> {
  const total = keys.reduce((sum, key) => sum + weights[key], 0);
  const exact = keys.map((key) => ({ key, share: (weights[key] * pages) / total }));
  const counts = new Map(exact.map(({ key, share }) => [key, Math.floor(share)]));
  let left = pages - [...counts.values()].reduce((a, b) => a + b, 0);
  for (const { key } of [...exact].sort((a, b) => (b.share % 1) - (a.share % 1))) {
    if (left === 0) break;
    counts.set(key, (counts.get(key) ?? 0) + 1);
    left--;
  }
  return Object.fromEntries(keys.map((k) => [k, counts.get(k) ?? 0])) as Record<K, number>;
}

/** Pages per Junior beat for a story length. */
export function pagesPerBeat(storyPages: StoryPageCount): Readonly<Record<JuniorStep, number>> {
  return split(juniorSteps, beatWeights, storyPages);
}

/** Pages per Explorer column for a story length. */
export function pagesPerColumn(storyPages: StoryPageCount): Readonly<Record<BoardColumn, number>> {
  return split(boardColumns, columnWeights, storyPages);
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
export function planToOutline(plan: PlannerPlan, storyPages: StoryPageCount): OutlinePage[] {
  return plan.structure === "junior_spine" ? spineToOutline(plan, storyPages) : boardToOutline(plan, storyPages);
}

function spineToOutline(plan: StoryPlan, storyPages: StoryPageCount): OutlinePage[] {
  const perBeat = pagesPerBeat(storyPages);
  const pages: OutlinePage[] = [];
  for (const beat of juniorSteps) {
    const answer = answerLabel(beat, plan.answers[beat]);
    for (let i = 0; i < perBeat[beat]; i++) {
      pages.push({ position: pages.length, beat, label: cardFor(beat).name, startsBeat: i === 0, note: i === 0 ? startNotes[beat](answer) : moreNotes[beat] });
    }
  }
  return pages;
}

/**
 * The Explorer board spread over the pages: each column gets its share, and
 * its cards (those with words) are spread over that share in order. A card
 * starts on a page with its own words as the note; when a column has more
 * cards than pages, a page's note joins the cards that start there, so none
 * is dropped. The pages a card keeps going on, and a column with no cards,
 * get the column's prompt (a parent template's, SS-69, when one is picked).
 * With several story types (SS-226) those pages take their prompts in turn.
 */
function boardToOutline(plan: BoardPlan, storyPages: StoryPageCount): OutlinePage[] {
  const perColumn = pagesPerColumn(storyPages);
  const pages: OutlinePage[] = [];
  for (const column of boardColumns) {
    const cards = plan.answers.board[column].filter((c) => c.text.trim() !== "");
    const n = perColumn[column];
    const prompts = boardPrompts(plan, column);
    let prompted = 0;
    for (let i = 0; i < n; i++) {
      // The cards that start on this page, in order. With more cards than
      // pages, a page gathers several, so every card is kept; with fewer, the
      // pages between cards get the column's prompt.
      const from = Math.ceil((i * cards.length) / n);
      const to = Math.ceil(((i + 1) * cards.length) / n);
      const starting = cards.slice(from, to);
      let note = starting.length > 0 ? starting.map((c) => c.text).join(" · ") : (prompts[prompted++ % prompts.length] ?? "");
      if (pages.length === 0 && plan.answers.character.name.trim()) note = `Meet ${plan.answers.character.name}. ${note}`;
      pages.push({ position: pages.length, beat: column, label: columnNames[column], startsBeat: i === 0, note });
    }
  }
  return pages;
}
