import type { JuniorStep } from "./story-plan";

/**
 * Idea dice (SS-79): three dice for a hero, a place and a problem. A roll gives
 * the child something to build on: it is shown as a prompt on the card and is
 * never stored as their answer. Curated, original, kid-safe lists, written by
 * us. No model call: works with the AI level set to Off.
 */
export const diceFaces = {
  hero: [
    "a robot who loves to bake",
    "a shy dragon",
    "a cat who wants to fly",
    "a tiny knight",
    "a lost penguin",
    "a girl who can talk to trees",
    "a boy with a magic pencil",
    "a very old turtle",
    "a snail in a hurry",
    "a friendly ghost",
    "a dog who is afraid of puddles",
    "a bear who collects buttons",
  ],
  place: [
    "a lighthouse by the sea",
    "a castle made of cake",
    "the bottom of the garden",
    "a train that never stops",
    "a cloud city",
    "a busy market",
    "a forest at night",
    "a rocket going to the moon",
    "a snowy mountain",
    "a library with secret doors",
    "an island shaped like a shoe",
    "a treehouse",
  ],
  problem: [
    "it starts to rain jelly",
    "the moon goes missing",
    "a door won't open",
    "everyone forgets their names",
    "the wind blows the map away",
    "a giant sneeze",
    "the colors start to fade",
    "a new neighbor seems grumpy",
    "the party is tomorrow and nothing is ready",
    "the river gets very loud",
    "a lost key",
    "the stars fall asleep",
  ],
} as const;

export type DiceStep = keyof typeof diceFaces;
export type DiceRoll = Readonly<Record<DiceStep, string>>;

/** Which planner card each die gives a prompt for. */
export const diceSteps: readonly DiceStep[] = ["hero", "place", "problem"];

export function isDiceStep(step: JuniorStep): step is DiceStep {
  return (diceSteps as readonly string[]).includes(step);
}

/** One roll of all three dice. `random` returns 0 ≤ n < 1 (injected in tests). */
export function rollDice(random: () => number = secureRandom): DiceRoll {
  const pick = <T,>(faces: readonly T[]): T => {
    const face = faces[Math.min(faces.length - 1, Math.floor(random() * faces.length))];
    if (face === undefined) throw new Error("A die needs at least one face");
    return face;
  };
  return { hero: pick(diceFaces.hero), place: pick(diceFaces.place), problem: pick(diceFaces.problem) };
}

function secureRandom(): number {
  const n = new Uint32Array(1);
  crypto.getRandomValues(n);
  return (n[0] ?? 0) / 2 ** 32;
}
