import { columnPrompt, emptyExplorerPlan, type BoardAnswers, type BoardColumn, type BoardPlan, type ExplorerPlan } from "./explorer-plan";

/**
 * Parent mode (SS-69, product plan §2 and §3.1): a parent writing a book for
 * their child gets the Explorer board's structures plus templates. A template
 * is a set of prompts we wrote: it fills in nothing and writes nothing, so the
 * parent writes every word (no one-click full book, §1 and §3.3b). The shape
 * matches `parent_board` plans in packages/db (`saveStoryPlan`), which saves
 * one only for the family's parent, on a book in parent mode.
 */

export const parentTemplates = ["bedtime", "first_day_of_school", "new_sibling", "family_history", "memory_book"] as const;
export type ParentTemplate = (typeof parentTemplates)[number];

export interface ParentPlan {
  readonly structure: "parent_board";
  readonly answers: BoardAnswers & { readonly template: ParentTemplate | null };
}

/** A plan on the board: the Explorer board or the parent board. */
export type AnyBoardPlan = ExplorerPlan | ParentPlan;

export const emptyParentPlan: ParentPlan = {
  structure: "parent_board",
  answers: { ...emptyExplorerPlan.answers, template: null },
};

export interface ParentTemplateInfo {
  readonly name: string;
  /** One line on what the template is for. */
  readonly about: string;
  /** What to think about for the main character and the setting. */
  readonly characterTip: string;
  readonly settingTip: string;
  /** What to think about in each part of the story. */
  readonly prompts: Readonly<Record<BoardColumn, string>>;
}

export const parentTemplateInfo: Readonly<Record<ParentTemplate, ParentTemplateInfo>> = {
  bedtime: {
    name: "Bedtime story",
    about: "A calm story that winds down to sleep, starring your child.",
    characterTip: "Who is the story about? Your child can be the hero.",
    settingTip: "Where do they get cosy, and how does the day wind down?",
    prompts: {
      beginning: "How does the day end? What does the hero do before bed?",
      middle: "A gentle adventure: where do they go in their imagination?",
      end: "How do they settle down to sleep? What is the last quiet thing they see?",
    },
  },
  first_day_of_school: {
    name: "First day of school",
    about: "Helps your child picture a big new day before it happens.",
    characterTip: "Who is starting school? What are they excited or nervous about?",
    settingTip: "Which class or school is it, and what does the morning look like?",
    prompts: {
      beginning: "Getting ready: breakfast, the bag, the way there.",
      middle: "New things: the teacher, the classroom, a new friend, a wobbly moment.",
      end: "Going home: what was the best part? What will tomorrow be like?",
    },
  },
  new_sibling: {
    name: "New sibling",
    about: "Gets your child ready for a new baby in the family.",
    characterTip: "Who is becoming a big brother or sister? How do they feel about it?",
    settingTip: "Where does the family meet the baby, and when?",
    prompts: {
      beginning: "Waiting for the baby: how does the family get ready?",
      middle: "Meeting the baby, and the big feelings that come with it.",
      end: "What makes a great big brother or sister? How are they still special?",
    },
  },
  family_history: {
    name: "Family history",
    about: "Tells your child where the family comes from.",
    characterTip: "Whose story is it? A grandparent, another relative, or the whole family.",
    settingTip: "Where and when does the story start?",
    prompts: {
      beginning: "Where the family comes from, and how it began.",
      middle: "The moments that shaped the family: moves, work, traditions.",
      end: "How it leads to your child today, and what you hope they remember.",
    },
  },
  memory_book: {
    name: "Memory book",
    about: "Keeps a holiday, a year or a special day to look back on.",
    characterTip: "Who is in these memories?",
    settingTip: "Which time does the book cover: a holiday, a year, a special day?",
    prompts: {
      beginning: "The first memory, or how it all began.",
      middle: "The moments you don't want to forget, one card each.",
      end: "Looking back: what it meant, and a note for the future.",
    },
  },
};

export function setTemplate(plan: ParentPlan, template: ParentTemplate | null): ParentPlan {
  return { ...plan, answers: { ...plan.answers, template } };
}

export function isParentPlan(plan: BoardPlan): plan is ParentPlan {
  return plan.structure === "parent_board";
}

/** The template on a board, or null (always null on the Explorer board). */
export function templateOf(plan: BoardPlan): ParentTemplate | null {
  return isParentPlan(plan) ? plan.answers.template : null;
}

/** The prompt for a column on either board: the template's, else the story type's, else the plain one. */
export function boardPrompt(plan: BoardPlan, column: BoardColumn): string {
  const template = templateOf(plan);
  return template ? parentTemplateInfo[template].prompts[column] : columnPrompt(plan, column);
}
