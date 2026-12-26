/**
 * The Explorer board (SS-68, product plan §3.1): a character sheet, a
 * setting, optional story types and beginning, middle and end cards. The
 * shape matches `explorer_board` plans in packages/db (`saveStoryPlan`).
 * Everything the child types is kept exactly as entered. Story types are sets
 * of prompts we wrote, never generated text.
 */

export const boardColumns = ["beginning", "middle", "end"] as const;
export type BoardColumn = (typeof boardColumns)[number];

/**
 * Saved plans store the ID (`explorerStoryTypes` in packages/db, kept the
 * same): never rename or remove one. Fairy tale, funny story, animal tale and
 * big feelings came with SS-133 (Phase 2), the last three with SS-226.
 */
export const storyTypes = ["adventure", "mystery", "friendship", "how_to", "poems", "fairy_tale", "funny", "animal_tale", "big_feelings", "valuable_lesson", "superhero", "supervillain"] as const;
export type StoryType = (typeof storyTypes)[number];

/** The most cards a column holds (`maxBoardCards` in packages/db). */
export const MAX_BOARD_CARDS = 12;
/** The longest card (packages/db checks the same). */
export const MAX_CARD_TEXT = 200;
/** The longest character or setting field (`maxAnswerTextLength` in packages/db). */
export const MAX_FIELD_TEXT = 500;

export interface BoardCard {
  readonly id: string;
  readonly text: string;
  /** From an AI storyline the author picked (SS-239): shown with the AI helper label, whatever they change. */
  readonly ai?: true;
}

/** The board's answers: the Explorer board's, and the parent board's (SS-69) with its template on top. */
export interface BoardAnswers {
  readonly character: { readonly name: string; readonly traits: string; readonly wants: string };
  readonly setting: { readonly place: string; readonly when: string };
  /** Any number of kinds, in the order they were picked (SS-226). */
  readonly storyTypes: readonly StoryType[];
  readonly board: Readonly<Record<BoardColumn, readonly BoardCard[]>>;
}

export interface ExplorerPlan {
  readonly structure: "explorer_board";
  readonly answers: BoardAnswers;
}

/** Any plan on the board: the Explorer board, or the parent board (`parent-plan.ts`). */
export interface BoardPlan {
  readonly structure: "explorer_board" | "parent_board";
  readonly answers: BoardAnswers;
}

export const emptyExplorerPlan: ExplorerPlan = {
  structure: "explorer_board",
  answers: {
    character: { name: "", traits: "", wants: "" },
    setting: { place: "", when: "" },
    storyTypes: [],
    board: { beginning: [], middle: [], end: [] },
  },
};

export const columnNames: Readonly<Record<BoardColumn, string>> = { beginning: "Beginning", middle: "Middle", end: "End" };

export interface StoryTypeInfo {
  readonly name: string;
  /** What to think about in each part of the story. */
  readonly prompts: Readonly<Record<BoardColumn, string>>;
}

export const storyTypeInfo: Readonly<Record<StoryType, StoryTypeInfo>> = {
  adventure: {
    name: "Adventure",
    prompts: { beginning: "Where does the journey start?", middle: "What gets in the way?", end: "What does your hero bring home?" },
  },
  mystery: {
    name: "Mystery",
    prompts: { beginning: "What strange thing happens?", middle: "What clues are found? Who seems suspicious?", end: "Who did it, and how is it solved?" },
  },
  friendship: {
    name: "Friendship",
    prompts: { beginning: "How do the friends meet?", middle: "What comes between them?", end: "How do they make up?" },
  },
  how_to: {
    name: "How-to",
    prompts: { beginning: "What will the reader learn?", middle: "What are the steps, in order?", end: "What does it look like when it's done?" },
  },
  poems: {
    name: "Poems",
    prompts: { beginning: "What is the first poem about?", middle: "Which poems come next?", end: "How does the last poem finish the book?" },
  },
  // SS-133. Like the rest, these ask about the story's characters, never about the child.
  fairy_tale: {
    name: "Fairy tale",
    prompts: {
      beginning: "Once upon a time: who is the hero, and what magic is in their world?",
      middle: "What spell, task or tricky creature stands in the way?",
      end: "How is the problem solved? Do they live happily ever after?",
    },
  },
  funny: {
    name: "Funny story",
    prompts: { beginning: "What silly thing starts it all?", middle: "How does it get sillier and sillier?", end: "What is the funniest way it could end?" },
  },
  animal_tale: {
    name: "Animal tale",
    prompts: {
      beginning: "Which animal is the hero, and where in the wild do they live?",
      middle: "What problem do they meet on land, in the sea or in the sky?",
      end: "How do they fix it in a way only that animal could?",
    },
  },
  big_feelings: {
    name: "Big feelings",
    prompts: {
      beginning: "Who has a big feeling, and what made them feel that way?",
      middle: "What do they try? What helps, and what doesn't?",
      end: "How do they feel now, and what did they find out?",
    },
  },
  // SS-226.
  valuable_lesson: {
    name: "Valuable lesson",
    prompts: {
      beginning: "What does the hero get wrong, or not know yet?",
      middle: "What happens because of it? Who or what helps them see it differently?",
      end: "What do they learn, and what do they do differently now?",
    },
  },
  superhero: {
    name: "Superhero",
    prompts: {
      beginning: "What powers does the hero have, and who needs their help?",
      middle: "What goes wrong that powers alone can't fix?",
      end: "How do they save the day, and who do they thank?",
    },
  },
  supervillain: {
    name: "Supervillain",
    prompts: {
      beginning: "Who is the villain, and what is their sneaky plan?",
      middle: "How does the plan start to go wrong? Who tries to stop it?",
      end: "Is the plan stopped, or does the villain change their mind?",
    },
  },
};

const plainPrompts: Readonly<Record<BoardColumn, string>> = { beginning: "How does the story start?", middle: "What happens in the middle?", end: "How does it end?" };

/** The prompts for a column: one from each story type picked, else the plain one. Never empty. */
export function columnPrompts(plan: BoardPlan, column: BoardColumn): readonly string[] {
  const types = plan.answers.storyTypes;
  return types.length > 0 ? types.map((type) => storyTypeInfo[type].prompts[column]) : [plainPrompts[column]];
}

type Answers = BoardAnswers;

// The edits below work on either board and keep everything else in the plan
// (the structure, and the parent board's template) as it is.
function withAnswers<P extends BoardPlan>(plan: P, change: (a: Answers) => Answers): P {
  return { ...plan, answers: { ...plan.answers, ...change(plan.answers) } };
}

export function setCharacter<P extends BoardPlan>(plan: P, field: keyof Answers["character"], value: string): P {
  return withAnswers(plan, (a) => ({ ...a, character: { ...a.character, [field]: value } }));
}

export function setSetting<P extends BoardPlan>(plan: P, field: keyof Answers["setting"], value: string): P {
  return withAnswers(plan, (a) => ({ ...a, setting: { ...a.setting, [field]: value } }));
}

/** Pick a story type, or drop it if it is already picked. */
export function toggleStoryType<P extends BoardPlan>(plan: P, type: StoryType): P {
  return withAnswers(plan, (a) => ({
    ...a,
    storyTypes: a.storyTypes.includes(type) ? a.storyTypes.filter((t) => t !== type) : [...a.storyTypes, type],
  }));
}

function withColumn<P extends BoardPlan>(plan: P, column: BoardColumn, change: (cards: readonly BoardCard[]) => readonly BoardCard[]): P {
  return withAnswers(plan, (a) => ({ ...a, board: { ...a.board, [column]: change(a.board[column]) } }));
}

export function canAddCard(plan: BoardPlan, column: BoardColumn): boolean {
  return plan.answers.board[column].length < MAX_BOARD_CARDS;
}

export function addCard<P extends BoardPlan>(plan: P, column: BoardColumn, id: string): P {
  if (!canAddCard(plan, column)) return plan;
  return withColumn(plan, column, (cards) => [...cards, { id, text: "" }]);
}

export function editCard<P extends BoardPlan>(plan: P, id: string, text: string): P {
  const at = findCard(plan, id);
  if (!at) return plan;
  return withColumn(plan, at.column, (cards) => cards.map((c) => (c.id === id ? edited(c, text) : c)));
}

/** A card emptied by the author starts over as their own: what they write next isn't the helper's. */
function edited(card: BoardCard, text: string): BoardCard {
  return text.trim() === "" ? { id: card.id, text } : { ...card, text };
}

export function removeCard<P extends BoardPlan>(plan: P, id: string): P {
  const at = findCard(plan, id);
  if (!at) return plan;
  return withColumn(plan, at.column, (cards) => cards.filter((c) => c.id !== id));
}

export function findCard(plan: BoardPlan, id: string): { column: BoardColumn; index: number } | null {
  for (const column of boardColumns) {
    const index = plan.answers.board[column].findIndex((c) => c.id === id);
    if (index >= 0) return { column, index };
  }
  return null;
}

/**
 * Move a card to a column, at an index (clamped). Moving into a full column
 * does nothing. Used by drag and drop and by the move buttons.
 */
export function moveCard<P extends BoardPlan>(plan: P, id: string, to: { column: BoardColumn; index: number }): P {
  const from = findCard(plan, id);
  if (!from) return plan;
  const card = plan.answers.board[from.column][from.index];
  if (!card) return plan;
  if (from.column !== to.column && !canAddCard(plan, to.column)) return plan;
  const without = withColumn(plan, from.column, (cards) => cards.filter((c) => c.id !== id));
  return withColumn(without, to.column, (cards) => {
    const index = Math.max(0, Math.min(to.index, cards.length));
    return [...cards.slice(0, index), card, ...cards.slice(index)];
  });
}

/** What a storyline gives a part: its plot points, in order. */
export type StorylineParts = Readonly<Partial<Record<BoardColumn, readonly string[]>>>;

/** Whether every picked part fits on the board next to the cards already there. */
export function storylineFits(plan: BoardPlan, parts: StorylineParts, added: ReadonlyMap<string, string>): boolean {
  return boardColumns.every((column) => keptCards(plan, parts, added, column).length + (parts[column]?.length ?? 0) <= MAX_BOARD_CARDS);
}

/**
 * Put the picked parts of AI storylines on the board (SS-239), after the
 * author's own cards, which always stay. `added` holds the cards (ID to text)
 * put there by an earlier pick: in a part picked again, the ones the author
 * hasn't changed make room for the new ones.
 */
export function addStoryline<P extends BoardPlan>(plan: P, parts: StorylineParts, added: ReadonlyMap<string, string>, newId: () => string): P {
  if (!storylineFits(plan, parts, added)) return plan;
  return boardColumns.reduce((next, column) => {
    const points = parts[column];
    if (points === undefined) return next;
    return withColumn(next, column, () => [...keptCards(plan, parts, added, column), ...points.map((text) => ({ id: newId(), text, ai: true as const }))]);
  }, plan);
}

function keptCards(plan: BoardPlan, parts: StorylineParts, added: ReadonlyMap<string, string>, column: BoardColumn): readonly BoardCard[] {
  const cards = plan.answers.board[column];
  // An empty card holds nothing of the author's, so a pick takes its place.
  return parts[column] === undefined ? cards : cards.filter((card) => card.text.trim() !== "" && added.get(card.id) !== card.text);
}

/** A full plot board: a named character and at least one card with words in each part. */
export function isBoardReady(plan: BoardPlan): boolean {
  const a = plan.answers;
  return a.character.name.trim() !== "" && boardColumns.every((column) => a.board[column].some((c) => c.text.trim() !== ""));
}
