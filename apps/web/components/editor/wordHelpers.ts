import type { BookPageView } from "./BookPageEditor";

type WordHelpers = Pick<BookPageView, "canWrite" | "scribe" | "voiceTyping" | "storyCoach" | "wordHelper" | "pageDraft" | "writingHelp">;

/** Whether this person gets any panel that helps with the words: they have a column of their own, so the editor needs more room. */
export function hasWordHelpers(page: WordHelpers): boolean {
  const writes = page.canWrite ?? true;
  return Boolean(page.scribe || page.storyCoach || page.writingHelp || (writes && (page.voiceTyping || page.wordHelper || page.pageDraft)));
}

/** The editor's frame: everything on the page lines up with its edges. */
export function editorFrameClass(page: WordHelpers): string {
  return `mx-auto flex flex-col gap-4 px-4 sm:px-8 ${hasWordHelpers(page) ? "max-w-[1664px]" : "max-w-6xl"}`;
}
