import type { BoardAnswers, BoardColumn } from "./explorer-plan";
import type { JuniorStep } from "./story-plan";

/**
 * More prompts for the outline's pages without a card (SS-233): questions we
 * wrote, with the author's own words in them where the plan has them. They
 * follow the template's and story types' prompts, in story order, so a book
 * doesn't ask the same thing on page after page. Never generated, never page
 * text, and (like every prompt) about the story, not about the child.
 *
 * There are enough of them that the longest book never repeats one: a
 * column's plain, template or story type prompt and these cover its pages.
 */
export function boardPagePrompts(answers: BoardAnswers, column: BoardColumn): readonly string[] {
  const typedName = answers.character.name.trim();
  const who = typedName || "the hero";
  const wants = answers.character.wants.trim() !== "";
  const place = answers.setting.place.trim() !== "";
  const prompts: Readonly<Record<BoardColumn, readonly string[]>> = {
    beginning: [
      place ? `Show the place. What can ${who} see and hear there?` : `Where is ${who}? What can they see and hear?`,
      wants ? `What shows us what ${who} wants?` : `What does ${who} want more than anything?`,
      `Who else does ${who} meet?`,
      "What happens that changes everything?",
      `What does ${who} decide to do?`,
    ],
    middle: [
      wants ? `What does ${who} try first to get what they want?` : `What does ${who} try first?`,
      "Does it work? What happens instead?",
      `Who helps ${who}, or gets in the way?`,
      `Where does ${who} go next, and what is different there?`,
      `What does ${who} say, and what do they hear back?`,
      "What makes things harder?",
      `How does ${who} feel now? What does their face show?`,
      "What surprise is waiting?",
      `What does ${who} try that they haven't tried before?`,
      "What is the trickiest moment of all?",
      "What gives us a clue about how it will end?",
    ],
    end: [
      wants ? `Does ${who} get what they wanted, or something better?` : `What does ${who} do to put things right?`,
      `How do the others feel about ${who} now?`,
      `What is different about ${who} from the start of the story?`,
      place ? "What does the place look like now?" : "Where does everyone go next?",
      "What is the very last picture we see?",
    ],
  };
  return prompts[column];
}

/** What the pages that keep a Junior card going ask, in turn. Enough for the longest book. */
export const juniorPagePrompts: Readonly<Record<JuniorStep, readonly string[]>> = {
  hero: ["What does your hero like to do?", "Who are your hero's friends?", "What is special about your hero?"],
  place: ["What can your hero see, hear or smell there?", "Who else is there?", "What is your hero doing there?"],
  problem: [
    "What happens next? Does it get worse?",
    "How does your hero feel?",
    "Who else sees the problem?",
    "What does everyone say?",
    "What is the hardest part?",
  ],
  fix: [
    "What does your hero try? Does it work?",
    "Who helps your hero?",
    "What else can your hero try?",
    "What does your hero say?",
    "What is the big surprise?",
    "What is the bravest thing your hero does?",
    "What happens when it works?",
  ],
  ending: ["How does everyone feel now?"],
};
