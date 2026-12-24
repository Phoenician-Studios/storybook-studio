import type { StoryPlanAnswer } from "@storybook-studio/db/access";
import { answerLabel } from "@/lib/planner/junior-cards";

/** What a screen needs to name a book: its title and, until it has one, its hero. */
export interface NamedBook {
  readonly title: string;
  readonly hero?: StoryPlanAnswer | null;
}

/** The book's title; until it has one, its hero (SS-218, SS-229), as the planner says it; else `fallback`. */
export function bookName({ title, hero }: NamedBook, fallback = "Untitled story"): string {
  return title.trim() || answerLabel("hero", hero ?? undefined)?.trim() || fallback;
}
