/**
 * The Junior story spine (product plan §3.1): five cards, each answered by
 * tapping a picture or typing the child's own idea. The shape matches the
 * `story_plan` table (structure + answers JSON), so saving it (plan step 2)
 * is a straight write (`saveStoryPlan` in packages/db). The child's words are kept exactly as typed.
 */
export const juniorSteps = ["hero", "place", "problem", "fix", "ending"] as const;
export type JuniorStep = (typeof juniorSteps)[number];

export type Answer =
  | { readonly kind: "choice"; readonly choiceId: string }
  | { readonly kind: "typed"; readonly text: string };

export interface StoryPlan {
  readonly structure: "junior_spine";
  readonly answers: Partial<Readonly<Record<JuniorStep, Answer>>>;
}

/** The longest typed answer the server saves (`maxAnswerTextLength` in packages/db). */
export const maxTypedAnswerLength = 500;

export const emptyJuniorPlan: StoryPlan = { structure: "junior_spine", answers: {} };

/** Record an answer. Typed text is stored exactly as entered: no trimming, no fixing. */
export function answer(plan: StoryPlan, step: JuniorStep, value: Answer): StoryPlan {
  return { ...plan, answers: { ...plan.answers, [step]: value } };
}

/** The first step without an answer, or null when the spine is complete. */
export function nextUnanswered(plan: StoryPlan): JuniorStep | null {
  return juniorSteps.find((s) => !isAnswered(plan.answers[s])) ?? null;
}

export function isAnswered(value: Answer | undefined): boolean {
  if (!value) return false;
  return value.kind === "choice" || value.text.trim().length > 0;
}

export function isComplete(plan: StoryPlan): boolean {
  return nextUnanswered(plan) === null;
}
