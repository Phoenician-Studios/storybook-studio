"use client";

import { useId, useState } from "react";
import { flushSync } from "react-dom";
import { AiHelperLabel } from "@/components/ai/AiHelperLabel";
import type { AiLabelView } from "@/components/ai/types";
import { flushPendingSaves, lockPageWords } from "@/lib/editor/pendingSaves";
import { noteActionError } from "@/lib/outdatedPage";
import type { PageDraftActionResult, PageDraftFailure } from "@/lib/pageDraft/types";

const focus = "focus-visible:outline-4 focus-visible:outline-offset-3 focus-visible:outline-marigold";
const button = `min-h-12 rounded-[14px] bg-white px-5 text-[18px] font-bold text-ai disabled:opacity-60 ${focus}`;

/** Longer than any draft (packages/ai `maxPageDraftLength`), with room for the parent's changes. */
const maxDraftLength = 1500;

/** `keeping`: the page's own words are being saved in its history; `unsaved`: they couldn't be. */
type DraftStatus = "open" | "keeping" | "no_room" | "unsaved";

type State =
  | { readonly kind: "idle" }
  | { readonly kind: "asking" }
  | { readonly kind: "draft"; readonly label: AiLabelView; readonly rewrite: boolean; readonly status: DraftStatus }
  | { readonly kind: "added"; readonly rewrite: boolean }
  | { readonly kind: "skipped" }
  | { readonly kind: "failed"; readonly reason: PageDraftFailure };

const failureText: Readonly<Record<PageDraftFailure, string>> = {
  signed_out: "Sign in as a grown-up to get a draft.",
  needs_plan: "Add at least three cards to your plan first. A draft starts from your own story.",
  too_long: "Your plan and pages have too many words for a draft to start from. You can still write this page yourself.",
  personal_details: "Drafts don’t start from words with personal details (like a phone number, address or school). Take them out of your plan or page and try again.",
  safety_wording: "Some wording in your plan or page is on our safety list, so a draft can’t start from it. Harmless story lines can be caught too. Your words are unchanged.",
  no_draft: "No draft came back this time. You can try again.",
  unavailable: "Drafts aren’t available right now. Your words are unchanged.",
};

/**
 * An AI draft of one page's words, for the parent of a parent-written book
 * (SS-235; product plan §3.3b). The parent asks for this page, changes the
 * draft as they like, then adds it to the page or skips it. It is labelled
 * "AI helper" and never added by itself; words already on the page stay, and
 * the draft goes after them. On a page with words the parent can also ask for
 * a new version, which takes their place only when the parent says so (SS-238;
 * the page's history saves the old words first, or nothing is replaced). Every page at once is `StoryDraft`.
 * Never shown on a child's screen (the server decides).
 */
export function PageDraftPanel({
  pageId,
  label,
  ask,
  keep,
  hasWords = false,
  onAdd,
  onReplace,
}: {
  pageId: string;
  /** The AI helper label (packages/ai `aiOutputLabel`), passed in by the server. */
  label: AiLabelView;
  ask: (input: { pageId: string; rewrite?: boolean }) => Promise<PageDraftActionResult>;
  /** Save the page as it is now in its history, before a new version takes the place of its words. */
  keep: (input: { pageId: string }) => Promise<{ readonly ok: boolean }>;
  /** The page has words, so a new version of it can be asked for. */
  hasWords?: boolean;
  /** Add the words after the page's own, as an ordinary edit. False when the page didn't take them. */
  onAdd: (words: string) => boolean;
  /** Put the words in place of the page's own, as an ordinary edit. False when the page didn't take them. */
  onReplace: (words: string) => boolean;
}) {
  const [state, setState] = useState<State>({ kind: "idle" });
  const [draft, setDraft] = useState("");
  const draftId = useId();

  const getDraft = async (rewrite: boolean) => {
    setState({ kind: "asking" });
    try {
      // The draft carries on from the page's saved words: send any the editor hasn't yet.
      const result: PageDraftActionResult = (await flushPendingSaves()) ? await ask(rewrite ? { pageId, rewrite } : { pageId }) : { ok: false, reason: "unavailable" };
      if (result.ok) {
        setDraft(result.draft);
        setState({ kind: "draft", label: result.label, rewrite, status: "open" });
      } else setState({ kind: "failed", reason: result.reason });
    } catch (error) {
      noteActionError(error);
      setState({ kind: "failed", reason: "unavailable" });
    }
  };

  /** True once the page's own words, saved, are in its history. */
  const keepOldWords = async (): Promise<boolean> => {
    // Nothing typed meanwhile may be replaced without being kept.
    const release = lockPageWords(pageId);
    try {
      return (await flushPendingSaves()) && (await keep({ pageId })).ok;
    } catch (error) {
      noteActionError(error);
      return false;
    } finally {
      // The editor must be unlocked now, not on its next render: the new words go in right after.
      flushSync(release);
    }
  };

  const add = async (shown: AiLabelView, rewrite: boolean) => {
    if (rewrite) {
      setState({ kind: "draft", label: shown, rewrite, status: "keeping" });
      if (!(await keepOldWords())) {
        setState({ kind: "draft", label: shown, rewrite, status: "unsaved" });
        return;
      }
    }
    if ((rewrite ? onReplace : onAdd)(draft.trim())) {
      setDraft("");
      setState({ kind: "added", rewrite });
    } else setState({ kind: "draft", label: shown, rewrite, status: "no_room" });
  };

  return (
    <section aria-labelledby="page-draft-heading" className="flex max-w-xl flex-col gap-3 rounded-3xl bg-ai-soft p-4 text-ink">
      <div className="flex items-center gap-2">
        <h2 id="page-draft-heading" className="flex-1 text-[20px] font-semibold">
          Draft this page
        </h2>
        <AiHelperLabel label={label} />
      </div>
      <p className="text-[16px]">
        A computer helper can write a first draft of this page from your story plan. Change it, add it or skip it. Words already on the page stay unless you replace them.
      </p>

      {state.kind === "draft" ? (
        <div className="flex flex-col gap-2 rounded-2xl bg-white p-3">
          <AiHelperLabel label={state.label} />
          <label htmlFor={draftId} className="text-[16px] font-bold">
            {state.rewrite ? "New version of this page" : "Draft for this page"}
          </label>
          <textarea
            id={draftId}
            value={draft}
            maxLength={maxDraftLength}
            readOnly={state.status === "keeping"}
            onChange={(e) => setDraft(e.target.value)}
            rows={7}
            className={`rounded-[14px] border-2 border-sand bg-white p-3 font-story text-[18px] ${focus}`}
          />
        </div>
      ) : null}

      <div className="flex flex-wrap gap-2">
        {state.kind === "draft" ? (
          <>
            <button type="button" className={button} disabled={draft.trim() === "" || state.status === "keeping"} onClick={() => void add(state.label, state.rewrite)}>
              {state.rewrite ? "Use this instead" : "Add to my page"}
            </button>
            <button
              type="button"
              className={button}
              disabled={state.status === "keeping"}
              onClick={() => {
                setDraft("");
                setState({ kind: "skipped" });
              }}
            >
              Skip this draft
            </button>
          </>
        ) : (
          <>
            <button type="button" className={button} disabled={state.kind === "asking"} onClick={() => void getDraft(false)}>
              {hasWords ? "Carry on from my words" : state.kind === "added" || state.kind === "skipped" ? "Get another draft" : "Get a draft"}
            </button>
            {hasWords ? (
              <button type="button" className={button} disabled={state.kind === "asking"} onClick={() => void getDraft(true)}>
                Write this page a new way
              </button>
            ) : null}
          </>
        )}
      </div>

      <div aria-live="polite" className="text-[16px]">
        {state.kind === "asking" ? <p className="font-bold text-ai">Writing a draft from your plan…</p> : null}
        {state.kind === "draft" && state.status === "no_room" ? <p>The draft didn’t fit on this page. Make it shorter, or pick a layout with more room for words.</p> : null}
        {state.kind === "draft" && state.status === "unsaved" ? <p>We couldn’t save the words you have now, so nothing was replaced. Please try again in a moment.</p> : null}
        {state.kind === "added" ? (
          <p>{state.rewrite ? "Your page has the new version. The words you had are in this page’s earlier versions." : "Added to your page. Keep changing it until it sounds like you."}</p>
        ) : null}
        {state.kind === "skipped" ? <p>Skipped. Nothing on your page changed.</p> : null}
        {state.kind === "failed" ? <p>{failureText[state.reason]}</p> : null}
      </div>
    </section>
  );
}
