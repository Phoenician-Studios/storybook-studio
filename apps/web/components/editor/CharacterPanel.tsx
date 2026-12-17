"use client";

import { useState } from "react";
import type { LibraryTile } from "./useCharacterLibrary";
import { PlacedControls } from "./PlacePanel";

const button =
  "min-h-12 rounded-[14px] border-2 border-line bg-white px-3 text-[15px] font-bold text-ink disabled:opacity-40 focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-teal";
const tile =
  "flex h-[84px] w-[84px] flex-col items-center justify-center rounded-2xl border-2 p-1.5 text-ink focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-teal";

/** "Character 3": the oldest is 1, so a name stays put as new ones are saved (the list is newest first). */
export function characterName(index: number, count: number): string {
  return `Character ${count - index}`;
}

/**
 * "My characters" (SS-75, the Editor board's side panel): the family's saved
 * characters to put on this page, and "Save one" to save the whole picture
 * or a part cut out of it. With a character selected on the picture, it can
 * be moved, resized, flipped or removed with buttons (or dragged). Not AI:
 * every character is a drawing someone in the family made.
 */
export function CharacterPanel({
  tiles,
  full,
  busy,
  cutting,
  notice,
  selectedIsCharacter,
  onPlace,
  onSaveWhole,
  onStartCutout,
  onCancelCutout,
  onRemove,
  onNudge,
  onResize,
  onFlip,
  onRemoveSelected,
  onDone,
}: {
  tiles: readonly LibraryTile[];
  full: boolean;
  /** Saving or removing: buttons wait. */
  busy: boolean;
  /** "Cut out a part" is on: dragging on the picture picks the part. */
  cutting: boolean;
  /** What just happened, said plainly (saved, nothing to save, didn't work). */
  notice: string | null;
  selectedIsCharacter: boolean;
  onPlace: (id: string) => void;
  onSaveWhole: () => void;
  onStartCutout: () => void;
  onCancelCutout: () => void;
  onRemove: (id: string) => void;
  onNudge: (dx: number, dy: number) => void;
  onResize: (factor: number) => void;
  onFlip: () => void;
  onRemoveSelected: () => void;
  onDone: () => void;
}) {
  const [saving, setSaving] = useState(false);
  const [removing, setRemoving] = useState(false);
  const anyRemovable = tiles.some((t) => t.canRemove);

  return (
    <section aria-labelledby="characters-heading" className="flex w-[320px] flex-col gap-3 rounded-[20px] bg-white p-[18px]">
      <h2 id="characters-heading" className="font-story text-[17px] font-semibold">
        My characters
      </h2>
      <div className="flex flex-wrap gap-2.5">
        {tiles.map((t, i) => {
          const name = characterName(i, tiles.length);
          const disabled = busy || t.src === null || (removing && !t.canRemove);
          return (
            <button
              key={t.id}
              type="button"
              disabled={disabled}
              aria-label={removing ? `Remove ${name}` : `Put ${name} on your picture`}
              onClick={() => (removing ? onRemove(t.id) : onPlace(t.id))}
              className={`${tile} ${removing && t.canRemove ? "border-error bg-white" : "border-line bg-[#FFF9F0]"} disabled:opacity-40`}
            >
              {t.src ? (
                // eslint-disable-next-line @next/next/no-img-element -- a blob: URL kept in this tab; next/image doesn't apply
                <img src={t.src} alt="" className="max-h-[52px] max-w-[68px] object-contain" />
              ) : (
                <span aria-hidden="true" className="h-[52px] w-[52px] rounded-xl bg-line" />
              )}
              <span className="text-[13px] font-bold">{name.replace("Character ", "#")}</span>
            </button>
          );
        })}
        {!removing ? (
          <button
            type="button"
            aria-expanded={saving}
            disabled={busy || cutting}
            onClick={() => setSaving((v) => !v)}
            className={`${tile} border-dashed border-sand bg-white text-[14px] font-bold text-ink-muted disabled:opacity-40`}
          >
            <svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" aria-hidden="true">
              <path d="M12 5v14M5 12h14" />
            </svg>
            Save one
          </button>
        ) : null}
      </div>

      {saving && !cutting ? (
        <div role="group" aria-label="Save a character" className="flex flex-col gap-2 border-t border-line pt-3">
          {full ? (
            <p className="text-[14px] text-ink-muted">Your characters are full. Remove one to save another.</p>
          ) : (
            <>
              <button
                type="button"
                disabled={busy}
                onClick={() => {
                  setSaving(false);
                  onSaveWhole();
                }}
                className={button}
              >
                Save my whole picture
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => {
                  setSaving(false);
                  onStartCutout();
                }}
                className={button}
              >
                Cut out a part
              </button>
            </>
          )}
          <button type="button" onClick={() => setSaving(false)} className={button}>
            Not now
          </button>
        </div>
      ) : null}

      {cutting ? (
        <div className="flex flex-col gap-2 border-t border-line pt-3">
          <p className="text-[15px] font-bold">Drag a box around the part to save.</p>
          <button type="button" onClick={onCancelCutout} className={button}>
            Stop cutting out
          </button>
        </div>
      ) : null}

      {anyRemovable && !cutting ? (
        <button type="button" aria-pressed={removing} disabled={busy} onClick={() => setRemoving((v) => !v)} className={button}>
          {removing ? "Done removing" : "Remove one"}
        </button>
      ) : null}

      {notice ? (
        <p role="status" className="text-[15px] font-bold text-teal">
          {notice}
        </p>
      ) : (
        <p role="status" className="text-[14px] text-ink-muted">
          {tiles.length === 0 ? "Save a hero you drew, then put them on any page." : "Tap one to put it on this page."}
        </p>
      )}

      {selectedIsCharacter ? <PlacedControls onNudge={onNudge} onResize={onResize} onFlip={onFlip} onRemove={onRemoveSelected} onDone={onDone} /> : null}
    </section>
  );
}
