import type { PagePictureSource } from "@storybook-studio/ai";
import type { PagePictureInputs, PlanSubject } from "@storybook-studio/db/access";

// Turns what D1 holds for a page picture (SS-237) into the AI helper's input:
// the page's words, and the character, place and kinds of story the author
// planned. A picture card a child tapped becomes the plain words for it.

/** The hero cards' words (apps/web/lib/planner/junior-cards.ts; a test there keeps the two in step). */
export const heroCardWords: Readonly<Record<string, string>> = {
  dragon: "a little dragon",
  robot: "a robot",
  cat: "a brave cat",
  // The card says "A kid like me". The picture is of a made-up child, never of the author.
  kid: "a made-up kid",
};

/** The place cards' words. */
export const placeCardWords: Readonly<Record<string, string>> = {
  cave: "a cave on a hill",
  city: "a busy city",
  sea: "under the sea",
  space: "out in space",
};

/** Typed words as they are; a card's words by its ID; nothing for a card we don't know. */
function answerWords(answer: PlanSubject["hero"], cards: Readonly<Record<string, string>>): string {
  if (answer === null) return "";
  return answer.kind === "typed" ? answer.text : (cards[answer.choiceId] ?? "");
}

export function pagePictureSource({ text, subject }: Pick<PagePictureInputs, "text" | "subject">): PagePictureSource {
  return {
    pageWords: text,
    character: answerWords(subject?.hero ?? null, heroCardWords),
    traits: subject?.traits ?? "",
    place: answerWords(subject?.place ?? null, placeCardWords),
    kinds: (subject?.storyTypes ?? []).map((kind) => kind.replaceAll("_", " ")),
  };
}
