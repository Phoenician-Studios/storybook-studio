import type { Answer, JuniorStep } from "./story-plan";

export interface Choice {
  readonly id: string;
  readonly label: string;
  /** A picture for children who don't read yet. Decorative: the label is read out. */
  readonly picture: string;
  /** How a hero reads inside a question ("How does the robot fix it?"). */
  readonly promptName?: string;
}

export interface JuniorCard {
  readonly step: JuniorStep;
  /** Short name on the spine (mockup). */
  readonly name: string;
  /** The question. `{hero}` is replaced with the child's hero. */
  readonly prompt: string;
  readonly choices: readonly Choice[];
}

/** The five cards, in story order. Fixed text, written by us: never generated. */
export const juniorCards: readonly JuniorCard[] = [
  {
    step: "hero",
    name: "Hero",
    prompt: "Who is your story about?",
    choices: [
      { id: "dragon", label: "A little dragon", picture: "🐉", promptName: "the little dragon" },
      { id: "robot", label: "A robot", picture: "🤖", promptName: "the robot" },
      { id: "cat", label: "A brave cat", picture: "🐱", promptName: "the brave cat" },
      { id: "kid", label: "A kid like me", picture: "🧒" },
    ],
  },
  {
    step: "place",
    name: "Place",
    prompt: "Where does it happen?",
    choices: [
      { id: "cave", label: "A cave on a hill", picture: "⛰️" },
      { id: "city", label: "A busy city", picture: "🏙️" },
      { id: "sea", label: "Under the sea", picture: "🌊" },
      { id: "space", label: "Out in space", picture: "🚀" },
    ],
  },
  {
    step: "problem",
    name: "Problem",
    prompt: "What goes wrong for {hero}?",
    choices: [
      { id: "lost", label: "Gets lost", picture: "❓" },
      { id: "dark", label: "Scared of the dark", picture: "🌙" },
      { id: "loses", label: "Loses something", picture: "🔒" },
      { id: "storm", label: "A big storm", picture: "⛈️" },
    ],
  },
  {
    step: "fix",
    name: "Fix",
    prompt: "How does {hero} fix it?",
    choices: [
      { id: "friend", label: "Asks a friend for help", picture: "🤝" },
      { id: "trick", label: "Thinks of a clever trick", picture: "💡" },
      { id: "brave", label: "Is very brave", picture: "💪" },
      { id: "sorry", label: "Says sorry", picture: "💛" },
    ],
  },
  {
    step: "ending",
    name: "Ending",
    prompt: "How does it end?",
    choices: [
      { id: "party", label: "A big party", picture: "🎉" },
      { id: "home", label: "Home safe and sound", picture: "🏠" },
      { id: "new-friend", label: "A new best friend", picture: "🌟" },
      { id: "sleep", label: "Off to sleep", picture: "😴" },
    ],
  },
];

export function cardFor(step: JuniorStep): JuniorCard {
  const card = juniorCards.find((c) => c.step === step);
  if (!card) throw new Error(`No card for ${step}`);
  return card;
}

/** How an answer reads on the spine and in prompts. */
export function answerLabel(step: JuniorStep, value: Answer | undefined): string | undefined {
  if (!value) return undefined;
  if (value.kind === "typed") return value.text.trim() ? value.text : undefined;
  return cardFor(step).choices.find((c) => c.id === value.choiceId)?.label;
}

/** The prompt with the child's hero in it, or "your hero" when there's no name to use. */
export function promptFor(card: JuniorCard, hero: Answer | undefined): string {
  let name = "your hero";
  if (hero?.kind === "typed" && hero.text.trim()) name = hero.text.trim();
  if (hero?.kind === "choice") name = cardFor("hero").choices.find((c) => c.id === hero.choiceId)?.promptName ?? name;
  // A callback, so the child's typed name goes in literally (no "$&"-style patterns).
  return card.prompt.replace("{hero}", () => name);
}
