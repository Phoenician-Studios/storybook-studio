"use client";

import type { StoryPageCount } from "@storybook-studio/book-layout";
import { useState } from "react";
import { AiDemoNotice } from "@/components/ai/AiDemoNotice";
import { AiHelperLabel } from "@/components/ai/AiHelperLabel";
import { noteActionError } from "@/lib/outdatedPage";
import { addStoryline, boardColumns, columnNames, storylineFits, type BoardColumn, type StorylineParts } from "@/lib/planner/explorer-plan";
import { type AnyBoardPlan, hasBasics } from "@/lib/planner/parent-plan";
import type { StorylinesFailure, StorylinesResult, StorylinesView, StorylineView } from "@/lib/storylines/types";
import { LengthPicker } from "./LengthPicker";

const focus = "focus-visible:outline-4 focus-visible:outline-offset-3 focus-visible:outline-marigold";
const button = `min-h-[60px] rounded-[18px] bg-white px-6 text-[18px] font-bold text-ai disabled:opacity-60 ${focus}`;

const failureText: Readonly<Record<StorylinesFailure, string>> = {
  signed_out: "Sign in again to get storylines.",
  needs_basics: "Add a main character, a place and a kind of story first.",
  too_long: "Your plan has too many words for the helper to read. Try shorter answers, or plan the story yourself.",
  check_words: "The helper can’t read this plan. It might have a phone number, an address or a word on our safety list. Your plan is unchanged.",
  none: "No storylines came back this time. You can try again.",
  unavailable: "Storylines aren’t available right now. You can still plan the story yourself.",
};

/** What the planner needs to offer storylines. */
export interface StorylinesControls {
  readonly view: StorylinesView;
  /** Save what's waiting, make the book's pages if there are none yet, and ask. */
  readonly ask: () => Promise<StorylinesResult>;
  /** The length to pick before asking, while the book has no pages. */
  readonly length: { readonly value: StoryPageCount; readonly onChange: (length: StoryPageCount) => void } | null;
}

/** A part the author picked, and the storyline it came from. */
interface Pick {
  readonly title: string;
  readonly points: readonly string[];
}

/**
 * AI storylines (SS-239; product plan §3.1): from the character, the setting
 * and the kind of story, a few plots to pick from. The author takes one
 * whole, or mixes a beginning, a middle and an end from different ones, and
 * keeps their picks when they ask for more. Nothing is picked for them. What
 * they use lands on the plot board as cards they can change.
 */
export function Storylines({
  plan,
  update,
  newId,
  onUsed,
  controls,
}: {
  plan: AnyBoardPlan;
  update: (next: AnyBoardPlan) => void;
  newId: () => string;
  /** The plot board has new cards. */
  onUsed: () => void;
  controls: StorylinesControls;
}) {
  const { view, ask, length } = controls;
  const [storylines, setStorylines] = useState<readonly StorylineView[]>([]);
  const [mix, setMix] = useState<Readonly<Partial<Record<BoardColumn, Pick>>>>({});
  // The cards put on the board from here, as they were: a new pick replaces the ones the author hasn't changed.
  const [added, setAdded] = useState<ReadonlyMap<string, string>>(new Map());
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const ready = hasBasics(plan);
  const mixed = boardColumns.filter((column) => mix[column] !== undefined);

  const askNow = async () => {
    setBusy(true);
    setMessage(null);
    try {
      const result = await ask();
      if (result.ok) setStorylines(result.storylines);
      else setMessage(failureText[result.reason]);
    } catch (error) {
      noteActionError(error);
      setMessage(failureText.unavailable);
    }
    setBusy(false);
  };

  const use = (parts: StorylineParts) => {
    if (!storylineFits(plan, parts, added)) {
      setMessage("Your plot board is full. Remove a few cards, then try again.");
      return;
    }
    const now = new Map(added);
    const next = addStoryline(plan, parts, added, () => {
      const id = newId();
      now.set(id, "");
      return id;
    });
    for (const card of boardColumns.flatMap((column) => next.answers.board[column])) if (now.get(card.id) === "") now.set(card.id, card.text);
    setAdded(now);
    setMix({});
    update(next);
    onUsed();
    setMessage("It’s on your plot board below. Change anything you like!");
  };

  const toggle = (column: BoardColumn, title: string, points: readonly string[]) =>
    setMix((current) => ({ ...current, [column]: current[column]?.points === points ? undefined : { title, points } }));

  return (
    <section aria-labelledby="storylines-h" className="flex flex-col gap-4 rounded-[28px] bg-ai-soft p-5 text-ink sm:p-7">
      {view.demo ? <AiDemoNotice /> : null}
      <div className="flex flex-wrap items-start gap-3">
        <h2 id="storylines-h" className="flex-1 font-story text-[28px] leading-tight font-semibold">
          {storylines.length > 0 ? "Pick your storyline" : "Want some storylines to pick from?"}
        </h2>
        {storylines.length > 0 ? <AiHelperLabel label={view.label} kid /> : null}
      </div>
      <p className="text-[17px]">
        {storylines.length > 0
          ? "Use a whole story, or tap the parts you like best to mix your own."
          : ready
            ? "A computer helper reads your character, setting and kind of story, and thinks of different plots. You choose, and you can change anything."
            : "First add your main character’s name, where it happens and what kind of story it is."}
      </p>
      {length && ready ? (
        <div className="flex flex-col gap-3">
          <h3 id="storylines-length-h" className="text-[18px] font-bold">
            How long is your book?
          </h3>
          <LengthPicker length={length.value} onLength={length.onChange} labelledBy="storylines-length-h" />
          <p className="text-[16px]">Asking for storylines makes your {length.value} empty pages too. The length stays the same after that.</p>
        </div>
      ) : null}
      {storylines.length > 0 ? (
        <ul aria-label="Storylines" className="grid list-none grid-cols-1 gap-4 p-0 md:grid-cols-3">
          {storylines.map((storyline) => (
            <li key={storyline.title} className="flex flex-col gap-3 rounded-[22px] bg-white p-4">
              <h3 className="font-story text-[22px] leading-tight font-semibold">{storyline.title}</h3>
              <AiHelperLabel label={view.label} />
              {boardColumns.map((column) => {
                const points = storyline.parts[column];
                const on = mix[column]?.points === points;
                return (
                  <button
                    key={column}
                    type="button"
                    aria-pressed={on}
                    onClick={() => toggle(column, storyline.title, points)}
                    className={`flex min-h-14 flex-col gap-1.5 rounded-[16px] border-[3px] p-3 text-left ${on ? "border-teal bg-teal-soft" : "border-line bg-paper"} ${focus}`}
                  >
                    <span className="flex w-full items-center justify-between gap-2 text-[15px] font-bold text-teal">
                      {columnNames[column]}
                      <span aria-hidden="true">{on ? "✓ In my mix" : "+ Mix"}</span>
                    </span>
                    {points.map((point) => (
                      <span key={point} className="text-[17px] leading-snug">
                        {point}
                      </span>
                    ))}
                  </button>
                );
              })}
              <button
                type="button"
                aria-label={`Use this whole story: ${storyline.title}`}
                onClick={() => use(storyline.parts)}
                className={`mt-auto min-h-[60px] rounded-[18px] bg-teal px-4 text-[18px] font-bold text-white ${focus}`}
              >
                Use this whole story
              </button>
            </li>
          ))}
        </ul>
      ) : null}
      {mixed.length > 0 ? (
        <div role="group" aria-labelledby="mix-h" className="flex flex-col gap-3 rounded-[22px] bg-white p-4">
          <h3 id="mix-h" className="text-[20px] font-semibold">
            Your mix
          </h3>
          <ul className="flex list-none flex-col gap-1 p-0 text-[17px]">
            {mixed.map((column) => (
              <li key={column}>
                <span className="font-bold">{columnNames[column]}</span> from {mix[column]?.title}
              </li>
            ))}
          </ul>
          <button
            type="button"
            onClick={() => use(Object.fromEntries(mixed.map((column) => [column, mix[column]?.points ?? []])))}
            className={`min-h-[60px] self-start rounded-[18px] bg-teal px-6 text-[18px] font-bold text-white ${focus}`}
          >
            Use my mix
          </button>
        </div>
      ) : null}
      <button type="button" className={`${button} self-start`} disabled={busy || !ready} onClick={() => void askNow()}>
        {storylines.length > 0 ? "Show me different ones" : "Show me storylines"}
      </button>
      <div aria-live="polite" className="text-[17px] font-bold">
        {busy ? <p className="text-ai">Thinking of storylines… This can take half a minute.</p> : null}
        {message ? <p>{message}</p> : null}
      </div>
    </section>
  );
}
