"use client";

import { useCallback, useEffect, useState } from "react";
import { flushPendingSaves } from "@/lib/editor/pendingSaves";
import { noteActionError } from "@/lib/outdatedPage";
import { currentStoryDraft, startStoryDraft } from "@/lib/storyDraft/run";
import type { StoryDraftFailure, StoryDraftWriteResult } from "@/lib/storyDraft/types";

export type StoryDraftState =
  | { readonly kind: "idle"; readonly failure: StoryDraftFailure | null }
  | { readonly kind: "writing" }
  | { readonly kind: "written"; readonly count: number; readonly missing: readonly number[] };

export type WriteStoryDraft = (input: { bookId: string }) => Promise<StoryDraftWriteResult>;

/**
 * Having AI write the book's empty pages (SS-238, SS-247): where it is, and
 * starting it. A screen opened while the book is being written joins in.
 */
export function useStoryDraft(bookId: string, write: WriteStoryDraft | undefined) {
  const [joined] = useState(() => currentStoryDraft(bookId));
  const [state, setState] = useState<StoryDraftState>(joined ? { kind: "writing" } : { kind: "idle", failure: null });
  const settle = useCallback((result: StoryDraftWriteResult) => {
    setState(result.ok ? { kind: "written", count: result.filled.length, missing: result.missing } : { kind: "idle", failure: result.reason });
  }, []);
  useEffect(() => {
    void joined?.then(settle);
  }, [joined, settle]);
  const start = async () => {
    if (!write || state.kind === "writing") return;
    setState({ kind: "writing" });
    settle(
      await startStoryDraft(bookId, async () => {
        try {
          // It starts from what is saved: send any answer or words still waiting first.
          return (await flushPendingSaves()) ? await write({ bookId }) : { ok: false, reason: "unavailable" };
        } catch (error) {
          noteActionError(error);
          return { ok: false, reason: "unavailable" };
        }
      }),
    );
  };
  return { state, start, clearFailure: () => setState((was) => (was.kind === "idle" ? { kind: "idle", failure: null } : was)) };
}

export const storyDraftFailureText: Readonly<Record<StoryDraftFailure, string>> = {
  signed_out: "Sign in again to get a draft.",
  all_written: "Every page already has words. Open a page to change it or to get a new version of it.",
  needs_plan: "There isn’t enough story for a draft yet. Pick a storyline or add at least three cards to your plot board.",
  too_long: "Your plan and pages have too many words for a draft to start from. You can still write the pages yourself.",
  personal_details: "Drafts don’t start from words with personal details (like a phone number, address or school). Take them out of your plan or pages and try again.",
  safety_wording: "Some wording in your plan or pages is on our safety list, so a draft can’t start from it. Harmless story lines can be caught too. Your words are unchanged.",
  check_words: "The helper can’t read these words. There might be a phone number, an address or a word on our safety list. Nothing changed.",
  no_draft: "No draft came back this time. You can try again.",
  unavailable: "Drafts aren’t available right now. Words you already had are unchanged.",
};

/** "There are no words for pages 5, 9 yet." */
export function stillEmptyText(missing: readonly number[]): string {
  return `There are no words for ${missing.length === 1 ? "page" : "pages"} ${missing.join(", ")} yet. You can write them yourself, or get a draft on the page.`;
}
