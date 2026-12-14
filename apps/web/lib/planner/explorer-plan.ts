/**
 * The Explorer board (SS-68, product plan §3.1): a character sheet, a
 * setting, an optional story type and beginning, middle and end cards. The
 * shape matches `explorer_board` plans in packages/db (`saveStoryPlan`).
 * Everything the child types is kept exactly as entered. Story types are sets
 * of prompts we wrote, never generated text.
 */

export const boardColumns = ["beginning", "middle", "end"] as const;
export type BoardColumn = (typeof boardColumns)[number];

export const storyTypes = ["adventure", "mystery", "friendship", "how_to", "poems"] as const;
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
}

export interface ExplorerPlan {
  readonly structure: "explorer_board";
  readonly answers: {
    readonly character: { readonly name: string; readonly traits: string; readonly wants: string };
    readonly setting: { readonly place: string; readonly when: string };
    readonly storyType: StoryType | null;
    readonly board: Readonly<Record<BoardColumn, readonly BoardCard[]>>;
  };
}

export const emptyExplorerPlan: ExplorerPlan = {
  structure: "explorer_board",
  answers: {
    character: { name: "", traits: "", wants: "" },
    setting: { place: "", when: "" },
    storyType: null,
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
};

/** The prompt for a column: the story type's when one is picked. */
export function columnPrompt(plan: ExplorerPlan, column: BoardColumn): string {
  const type = plan.answers.storyType;
  if (type) return storyTypeInfo[type].prompts[column];
  return { beginning: "How does the story start?", middle: "What happens in the middle?", end: "How does it end?" }[column];
}

type Answers = ExplorerPlan["answers"];

function withAnswers(plan: ExplorerPlan, change: (a: Answers) => Answers): ExplorerPlan {
  return { ...plan, answers: change(plan.answers) };
}

export function setCharacter(plan: ExplorerPlan, field: keyof Answers["character"], value: string): ExplorerPlan {
  return withAnswers(plan, (a) => ({ ...a, character: { ...a.character, [field]: value } }));
}

export function setSetting(plan: ExplorerPlan, field: keyof Answers["setting"], value: string): ExplorerPlan {
  return withAnswers(plan, (a) => ({ ...a, setting: { ...a.setting, [field]: value } }));
}

export function setStoryType(plan: ExplorerPlan, type: StoryType | null): ExplorerPlan {
  return withAnswers(plan, (a) => ({ ...a, storyType: type }));
}

function withColumn(plan: ExplorerPlan, column: BoardColumn, change: (cards: readonly BoardCard[]) => readonly BoardCard[]): ExplorerPlan {
  return withAnswers(plan, (a) => ({ ...a, board: { ...a.board, [column]: change(a.board[column]) } }));
}

export function canAddCard(plan: ExplorerPlan, column: BoardColumn): boolean {
  return plan.answers.board[column].length < MAX_BOARD_CARDS;
}

export function addCard(plan: ExplorerPlan, column: BoardColumn, id: string): ExplorerPlan {
  if (!canAddCard(plan, column)) return plan;
  return withColumn(plan, column, (cards) => [...cards, { id, text: "" }]);
}

export function editCard(plan: ExplorerPlan, id: string, text: string): ExplorerPlan {
  const at = findCard(plan, id);
  if (!at) return plan;
  return withColumn(plan, at.column, (cards) => cards.map((c) => (c.id === id ? { ...c, text } : c)));
}

export function removeCard(plan: ExplorerPlan, id: string): ExplorerPlan {
  const at = findCard(plan, id);
  if (!at) return plan;
  return withColumn(plan, at.column, (cards) => cards.filter((c) => c.id !== id));
}

export function findCard(plan: ExplorerPlan, id: string): { column: BoardColumn; index: number } | null {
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
export function moveCard(plan: ExplorerPlan, id: string, to: { column: BoardColumn; index: number }): ExplorerPlan {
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

/** Ready to make pages: a named character and at least one card with words in each part. */
export function isBoardReady(plan: ExplorerPlan): boolean {
  const a = plan.answers;
  return a.character.name.trim() !== "" && boardColumns.every((column) => a.board[column].some((c) => c.text.trim() !== ""));
}
