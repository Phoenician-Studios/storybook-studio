"use client";

import { useId, useState } from "react";
import { AiHelperLabel } from "./AiHelperLabel";
import type { PagePictureView } from "./types";

/**
 * "Which one goes in your book?" (SS-86; the Magic Polish board, SS-83
 * builds the generation). The child's original is the first choice, framed
 * as theirs and "Always kept", and it is selected every time the picker
 * opens: AI versions are offered next to it, never chosen in advance
 * (CLAUDE.md). Every AI version carries the "AI helper" label. Native radio
 * inputs, so it works with a keyboard, a switch and a screen reader; each
 * choice is far bigger than 48 × 48 px.
 *
 * Page pictures (SS-237, `madeFrom="words"`) use the same picker. A page with
 * no drawing then opens on "No picture for now" instead.
 */
export function AiVersionPicker({
  picture,
  madeBy,
  madeFrom,
  busy = false,
  onConfirm,
}: {
  picture: PagePictureView;
  /** The child's nickname, for "Made by Mia". */
  madeBy: string;
  /** What the AI versions were made from. */
  madeFrom: "drawing" | "words";
  busy?: boolean;
  /** The choice the child confirmed: an AI version's ID, or null to keep the original. */
  onConfirm: (versionId: string | null) => void;
}) {
  // Always opens on the original, whatever is in the book now.
  const [selected, setSelected] = useState<string | null>(null);
  const name = useId();
  const original = selected === null;
  // Only a page picture can be offered on a page with nothing drawn on it.
  const nothingDrawn = madeFrom === "words" && picture.originalImageUrl === null;

  return (
    <form
      className="flex flex-col gap-4"
      onSubmit={(e) => {
        e.preventDefault();
        onConfirm(selected);
      }}
    >
      <fieldset className="m-0 border-0 p-0">
        <legend className="mb-3 font-story text-[28px] font-semibold text-ink">Which one goes in your book?</legend>
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <Choice name={name} value="" checked={original} onSelect={() => setSelected(null)} kind="original">
            <Picture url={picture.originalImageUrl} alt={nothingDrawn ? "" : "Your drawing"} />
            <span className="flex w-full flex-wrap items-center gap-2">
              <span className="flex-1 font-story text-[20px] font-semibold">{nothingDrawn ? "No picture for now" : "Keep my drawing"}</span>
              {nothingDrawn ? null : (
                <>
                  <span className="rounded-full bg-marigold-soft px-2 py-0.5 text-[13px] font-bold text-marigold-ink">Made by {madeBy}</span>
                  <span className="text-[13px] font-bold text-ink-muted">Always kept</span>
                </>
              )}
            </span>
          </Choice>
          {picture.versions.map((v) => (
            <Choice key={v.id} name={name} value={v.id} checked={selected === v.id} onSelect={() => setSelected(v.id)} kind="ai">
              <Picture url={v.imageUrl} alt={`${v.name}, made by a computer from your ${madeFrom}`} />
              <span className="flex w-full flex-wrap items-center gap-2">
                <span className="flex-1 font-story text-[20px] font-semibold">{v.name}</span>
                <AiHelperLabel label={v.label} />
                {v.inBook ? <span className="text-[13px] font-bold text-ink-muted">In your book now</span> : null}
              </span>
            </Choice>
          ))}
        </div>
      </fieldset>
      <button
        type="submit"
        disabled={busy}
        className="min-h-16 self-end rounded-[20px] bg-teal px-7 text-[20px] font-bold text-white disabled:opacity-50 focus-visible:outline-4 focus-visible:outline-offset-2 focus-visible:outline-marigold"
      >
        {!original ? "Put this one in my book" : nothingDrawn ? "Leave the picture out" : "Use my drawing"}
      </button>
    </form>
  );
}

function Choice({
  name,
  value,
  checked,
  onSelect,
  kind,
  children,
}: {
  name: string;
  value: string;
  checked: boolean;
  onSelect: () => void;
  kind: "original" | "ai";
  children: React.ReactNode;
}) {
  const frame = checked ? "border-4 border-teal" : kind === "original" ? "border-2 border-marigold" : "border-2 border-line";
  return (
    <label
      data-testid={kind === "original" ? "choice-original" : "choice-ai"}
      className={`relative flex min-h-[232px] cursor-pointer flex-col gap-2 rounded-[24px] bg-white p-3 text-ink has-[:focus-visible]:outline-4 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-marigold ${frame}`}
    >
      <input type="radio" name={name} value={value} checked={checked} onChange={onSelect} className="sr-only" />
      {children}
      {checked ? (
        <span aria-hidden="true" className="absolute right-3 top-3 grid h-9 w-9 place-items-center rounded-full bg-teal">
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="#fff" strokeWidth="3.2" strokeLinecap="round">
            <path d="M5 12l5 5 9-10" />
          </svg>
        </span>
      ) : null}
    </label>
  );
}

function Picture({ url, alt }: { url: string | null; alt: string }) {
  return (
    <span className="grid h-[170px] w-full place-items-center overflow-hidden rounded-[14px] bg-paper-kid">
      {/* Signed, short-lived URLs from our own origin; next/image optimisation isn't used on Workers. */}
      {/* eslint-disable-next-line @next/next/no-img-element */}
      {url ? <img src={url} alt={alt} className="h-full w-full object-contain" /> : <span className="text-[15px] text-ink-muted">No drawing yet</span>}
    </span>
  );
}
