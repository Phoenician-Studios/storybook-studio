import type { AiRunRequest } from "../client";
import type { AiCallContext } from "../hooks";
import { draftAuthor, draftReader, draftVoice, planLines, plainWords } from "../pageDraft/request";
import { pageIdeasWords, readPageIdeasOutput, type PageIdeasPlan } from "../pageIdeas";

// The story draft's provider request (SS-238, owner decision 2026-12-26;
// children's and family books since SS-240): Claude, through AI Gateway,
// writes a first draft of the words for every page that has none yet, in one
// call, from the author's own story plan. The author changes, keeps or leaves
// out each page.
//
// Stateless, like the page draft (SS-235): the call carries the plan, the
// ideas in use and the words already written. Nothing about the
// child or the family.

export const storyDraftProvider = "anthropic";
/** The same model as the other story helpers. Revisit when the provider is enabled. */
export const storyDraftModel = "claude-opus-5-5";
export const storyDraftPath = "v1/messages";

/** What a story draft starts from. Every string is the author's, or an idea they chose to use. */
export interface StoryDraftSource {
  /** A parent-written book. Otherwise the author may be a child (SS-240): the words are checked at the child's bar. */
  readonly parentMode: boolean;
  readonly plan: PageIdeasPlan;
  /** AI page ideas the author chose (SS-234), one per page; null for none. */
  readonly ideas: readonly (string | null)[] | null;
  /** The words on each page, in page order; empty for a page to draft. */
  readonly pageWords: readonly string[];
}

/** The pages with no words yet, from 0: the only ones a draft is for. */
export function pagesToDraft(source: Pick<StoryDraftSource, "pageWords">): readonly number[] {
  return source.pageWords.flatMap((words, position) => (words.trim() === "" ? [position] : []));
}

/** Fixed instructions. The output is still checked (`checkStoryDraft`) and moderated whatever the model does. */
export function storyDraftInstructions(parentMode: boolean): string {
  const who = draftAuthor(parentMode);
  return [
    `${draftReader(parentMode)} From the ${who}'s own story plan, you write a first draft of the words for the pages they ask for. The ${who} will change them, use them or leave them.`,
    'Reply with exactly one line for each page asked for, in order, each starting with a P, the page number and a colon: "P1: ", "P2: " and so on. Nothing before, between or after the lines.',
    "Each line is only the words for that page: one to three short sentences, at most 40 words. No title, no notes, no formatting and no description of the picture.",
    "Make the whole book one story: each page follows from the one before, the trouble builds through the middle, and the story ends on the last page and not before.",
    `Follow the plan: a page's card says what happens on it, and its idea says how it could go. With neither, link the cards around it. An idea may end in a question to the ${who}: answer it in the story, and never copy the question.`,
    // Moderation withholds any answer with these in it, and one page would cost the author the whole draft.
    'Give anyone the plan doesn\'t name one plain word for a name, never two capitalized words in a row: "Bella the bee", not "Bella Bee". Never write "I love you", not even in a quote: show love in another way, such as a hug.',
    `Some pages may already have words. They are the ${who}'s: fit your pages around them, and never write those pages again.`,
    ...draftVoice(parentMode),
  ].join("\n");
}

/** Every word the call would send that isn't ours, one per line: what it starts from, and what is checked before it. */
export function storyDraftWords(source: StoryDraftSource): string {
  return [pageIdeasWords(source.plan), ...(source.ideas ?? []).map((idea) => idea ?? ""), ...source.pageWords.map((words) => words.trim())].filter((words) => words !== "").join("\n");
}

export function storyDraftUserTurn(source: StoryDraftSource): string {
  const { parentMode, plan, ideas, pageWords } = source;
  const written = pageWords.flatMap((words, i) => (words.trim() === "" ? [] : [`The words already on page ${i + 1}: ${plainWords(words)}`]));
  const story = [...planLines(plan, ideas), ...(written.length === 0 ? [] : ["", ...written])].join("\n");
  const wanted = pagesToDraft(source).map((position) => position + 1);
  return `Here is the ${draftAuthor(parentMode)}'s story plan for a book of ${plan.pages.length} pages:\n\n<plan>\n${story}\n</plan>\n\nWrite the draft for these pages only: ${wanted.join(", ")}.`;
}

/** The provider body: the fixed instructions and the parent's story, nothing else. */
export function storyDraftBody(source: StoryDraftSource): Record<string, unknown> {
  return {
    model: storyDraftModel,
    max_tokens: 12_288,
    output_config: { effort: "low" },
    system: storyDraftInstructions(source.parentMode),
    messages: [{ role: "user", content: storyDraftUserTurn(source) }],
  };
}

/** The full client request for a story draft. */
export function storyDraftRequest(context: AiCallContext, source: StoryDraftSource): AiRunRequest {
  return {
    context,
    childInput: { kind: "text", text: storyDraftWords(source) },
    provider: storyDraftProvider,
    model: storyDraftModel,
    path: storyDraftPath,
    body: storyDraftBody(source),
    // The same Messages reader; its "no answer" line fails `checkStoryDraft`.
    readOutput: readPageIdeasOutput,
  };
}
