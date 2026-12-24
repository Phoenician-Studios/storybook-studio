"use client";

import { useId, useState } from "react";
import { AiHelperLabel } from "@/components/ai/AiHelperLabel";
import type { AiLabelView } from "@/components/ai/types";
import { flushPendingSaves } from "@/lib/editor/pendingSaves";
import { noteActionError } from "@/lib/outdatedPage";
import type { ParentWritingHelpActionResult, ParentWritingHelpFailure, WritingHelpKindOption } from "@/lib/parentWritingHelp/types";

const focus = "focus-visible:outline-4 focus-visible:outline-offset-3 focus-visible:outline-marigold";

/** The longest passage a parent can paste: one page's words (packages/ai `maxWritingHelpPassageLength`). */
const maxPassageLength = 1500;

const kinds: readonly { readonly kind: WritingHelpKindOption; readonly name: string; readonly hint: string }[] = [
  { kind: "structure", name: "Structure", hint: "Pacing, order and where the page could pause" },
  { kind: "rhyme", name: "Rhyme", hint: "Rhyming words and rhythm" },
  { kind: "editing", name: "Editing", hint: "Clearer wording for reading aloud" },
];

type State =
  | { readonly kind: "idle" }
  | { readonly kind: "asking" }
  | { readonly kind: "result"; readonly suggestions: readonly string[]; readonly note: string | null; readonly label: AiLabelView }
  | { readonly kind: "failed"; readonly reason: ParentWritingHelpFailure["reason"] };

const failureText: Readonly<Record<ParentWritingHelpFailure["reason"], string>> = {
  signed_out: "Sign in as a grown-up to use writing help.",
  needs_words: "Write a few words on this page first. Writing help works from your own words.",
  not_on_page: "That part isn’t on this page. Copy a sentence from this page’s words, or leave the box empty for the whole page.",
  too_long: "That’s more than one page of words. Writing help works on one page at a time.",
  personal_details: "Writing help doesn’t send words with personal details (like a phone number, address or school). Take them out and try again.",
  safety_wording:
    "Some wording here is on our safety list, so writing help can’t work on it. Harmless story lines can be caught too. Your words are unchanged. You can ask about another part of this page.",
  unavailable: "Writing help isn’t available right now.",
};

/**
 * Parent-mode writing help (SS-80; product plan §3.3b). On a page of a
 * parent-authored book, the parent picks structure, rhyme or editing help
 * for this page, or for a part of it they copy into the box, and gets a few
 * short suggestions, each labelled "AI helper".
 *
 * There is no "write my book" or "write this page" button, and no chat: the
 * only request is help on words already on this page. Suggestions are shown,
 * never applied: the parent changes their own words in the editor. Nothing is
 * kept between asks. Never shown on a child's screen (the server decides).
 */
export function ParentWritingHelpPanel({
  pageId,
  label,
  ask,
}: {
  pageId: string;
  /** The AI helper label (packages/ai `aiOutputLabel`), passed in by the server. */
  label: AiLabelView;
  ask: (input: { pageId: string; kind: WritingHelpKindOption; passage?: string }) => Promise<ParentWritingHelpActionResult>;
}) {
  const [kind, setKind] = useState<WritingHelpKindOption>("structure");
  const [passage, setPassage] = useState("");
  const [state, setState] = useState<State>({ kind: "idle" });
  const passageId = useId();

  const getIdeas = async () => {
    setState({ kind: "asking" });
    try {
      // Help reads the page's saved words: send any the editor hasn't yet.
      if (!(await flushPendingSaves())) {
        setState({ kind: "failed", reason: "unavailable" });
        return;
      }
      const part = passage.trim();
      const result = await ask(part.length > 0 ? { pageId, kind, passage: part } : { pageId, kind });
      if (result.ok) setState({ kind: "result", suggestions: result.suggestions, note: result.note, label: result.label });
      else setState({ kind: "failed", reason: result.reason });
    } catch (error) {
      noteActionError(error);
      setState({ kind: "failed", reason: "unavailable" });
    }
  };

  const asking = state.kind === "asking";
  return (
    <section aria-labelledby="writing-help-heading" className="flex max-w-xl flex-col gap-3 rounded-3xl bg-ai-soft p-4 text-ink">
      <div className="flex items-center gap-2">
        <h2 id="writing-help-heading" className="flex-1 text-[20px] font-semibold">
          Writing help
        </h2>
        <AiHelperLabel label={label} />
      </div>
      <p className="text-[16px]">
        Ideas from a computer helper for this page only. It never writes your book, and nothing on the page changes unless you edit it yourself.
      </p>

      <fieldset className="flex flex-col gap-2">
        <legend className="text-[16px] font-bold">What kind of help?</legend>
        <div className="flex flex-wrap gap-2">
          {kinds.map((k) => (
            <label
              key={k.kind}
              className={`flex min-h-12 cursor-pointer flex-col justify-center rounded-[14px] px-4 py-2 ${kind === k.kind ? "bg-ai text-white" : "bg-white text-ink"}`}
            >
              <span className="flex items-center gap-2 text-[17px] font-bold">
                <input type="radio" name={`writing-help-kind-${pageId}`} value={k.kind} checked={kind === k.kind} onChange={() => setKind(k.kind)} className={focus} />
                {k.name}
              </span>
              <span className="text-[14px]">{k.hint}</span>
            </label>
          ))}
        </div>
      </fieldset>

      <div className="flex flex-col gap-1">
        <label htmlFor={passageId} className="text-[16px] font-bold">
          Only part of this page? (optional)
        </label>
        <textarea
          id={passageId}
          value={passage}
          maxLength={maxPassageLength}
          onChange={(e) => setPassage(e.target.value)}
          rows={2}
          aria-describedby={`${passageId}-hint`}
          className={`rounded-[14px] bg-white p-3 text-[16px] ${focus}`}
        />
        <p id={`${passageId}-hint`} className="text-[14px]">
          Copy a sentence or a few lines from this page. Leave it empty for the whole page.
        </p>
      </div>

      <button
        type="button"
        onClick={() => void getIdeas()}
        disabled={asking}
        className={`min-h-12 self-start rounded-[14px] bg-white px-5 text-[18px] font-bold text-ai disabled:opacity-60 ${focus}`}
      >
        {state.kind === "result" ? "Get more ideas" : "Get ideas for this page"}
      </button>

      <div aria-live="polite" className="flex flex-col gap-2">
        {asking ? <p className="text-[16px] font-bold text-ai">Looking at your words…</p> : null}
        {state.kind === "result" ? (
          <div className="flex flex-col gap-2 rounded-2xl bg-white p-3">
            <AiHelperLabel label={state.label} />
            {state.suggestions.length > 0 ? (
              <ul className="flex list-disc flex-col gap-1 pl-5 text-[16px]" data-testid="writing-help-suggestions">
                {state.suggestions.map((s, i) => (
                  <li key={i}>{s}</li>
                ))}
              </ul>
            ) : (
              <p className="text-[16px]">{state.note}</p>
            )}
            <p className="text-[14px]">Suggestions only. Your words stay as you wrote them.</p>
          </div>
        ) : null}
        {state.kind === "failed" ? <p className="text-[16px]">{failureText[state.reason]}</p> : null}
      </div>
    </section>
  );
}
