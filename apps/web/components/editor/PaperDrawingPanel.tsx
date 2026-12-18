"use client";

import { useId, useState } from "react";
import { HearItButton } from "./HearItButton";
import { PlacedControls } from "./PlacePanel";
import type { PaperTile } from "./usePaperDrawings";

const button =
  "inline-flex min-h-12 items-center justify-center gap-2 rounded-[14px] border-2 border-line bg-white px-3 text-[15px] font-bold text-ink disabled:opacity-40 focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-teal";
const pickButton =
  "flex min-h-[64px] cursor-pointer items-center justify-center gap-2 rounded-[18px] border-2 border-teal bg-teal-soft px-3 text-[17px] font-bold text-teal-dark peer-focus-visible:outline-3 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-ink peer-disabled:cursor-not-allowed peer-disabled:opacity-40";

/** What the panel says, out loud too, so it doesn't rely on reading. */
export const paperHelp =
  "Draw on paper, then take a photo of it. We tidy it up for you and keep your photo too. Every photo is checked before it shows, so it can take a while.";

export const cameraIcon = (
  <svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <rect x="3" y="6" width="18" height="14" rx="3" />
    <circle cx="12" cy="13" r="3.5" />
    <path d="M9 6l1.5-2h3L15 6" />
  </svg>
);

const pictureIcon = (
  <svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <rect x="3" y="4" width="18" height="16" rx="2" />
    <circle cx="9" cy="10" r="2" />
    <path d="M21 17l-5-5-9 8" />
  </svg>
);

const hourglassIcon = (
  <svg width="30" height="30" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M6 3h12M6 21h12M7 3c0 5 10 5 10 9s-10 4-10 9M17 3c0 5-10 5-10 9s10 4 10 9" />
  </svg>
);

/** "Paper drawing 2": the oldest is 1, so a name stays put as new ones arrive (the list is newest first). */
export function paperName(index: number, count: number): string {
  return `Paper drawing ${count - index}`;
}

/**
 * "Photo of paper" (SS-74, the Editor board): take a photo of a drawing made
 * on paper, or choose one, and put it on the page. Each upload keeps the
 * photo as it was and, when clean-up ran, a tidied-up one (cropped,
 * straightened, the paper made white, colours brighter): "Tidied up" is
 * picked first and "As I drew it" is one tap away. Nothing shows until
 * image moderation passed it (SS-107): until then the tile shows an
 * hourglass. Not AI, and nothing looks at faces.
 */
export function PaperDrawingPanel({
  tiles,
  enabled,
  step,
  notice,
  selectedIsPaper,
  onUpload,
  onPlace,
  onRemove,
  onNudge,
  onResize,
  onRemoveSelected,
  onDone,
}: {
  tiles: readonly PaperTile[];
  /** Photo upload is on for this family. Off: the tray still shows what was uploaded. */
  enabled: boolean;
  step: "sending" | "cleaning" | null;
  /** What just happened, said plainly. */
  notice: string | null;
  selectedIsPaper: boolean;
  onUpload: (file: File) => void;
  onPlace: (id: string, src: string) => void;
  onRemove: (id: string) => void;
  onNudge: (dx: number, dy: number) => void;
  onResize: (factor: number) => void;
  onRemoveSelected: () => void;
  onDone: () => void;
}) {
  const ids = useId();
  const [removing, setRemoving] = useState(false);
  // Which picture each tile puts on the page: the tidied-up one unless the child picks their photo.
  const [asDrawn, setAsDrawn] = useState<ReadonlySet<string>>(new Set());
  const busy = step !== null;
  const anyRemovable = tiles.some((t) => t.canRemove);

  const pick = (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (file) onUpload(file);
  };

  return (
    <section aria-labelledby={`${ids}-heading`} className="flex w-[320px] flex-col gap-3 rounded-[20px] bg-white p-[18px]">
      <h2 id={`${ids}-heading`} className="flex items-center gap-2 font-story text-[17px] font-semibold">
        {cameraIcon}
        Photo of paper
      </h2>
      <p className="text-[15px]">{paperHelp}</p>
      <HearItButton text={paperHelp} label="Hear how" />

      {enabled ? (
        <div className="grid grid-cols-2 gap-2">
          <div>
            {/* The input itself takes focus and keyboard presses; the label is the big button. */}
            <input
              id={`${ids}-camera`}
              type="file"
              accept="image/jpeg,image/png,image/webp"
              capture="environment"
              disabled={busy}
              onChange={pick}
              className="peer sr-only"
            />
            <label htmlFor={`${ids}-camera`} className={pickButton}>
              {cameraIcon}
              Take a photo
            </label>
          </div>
          <div>
            <input id={`${ids}-file`} type="file" accept="image/jpeg,image/png,image/webp" disabled={busy} onChange={pick} className="peer sr-only" />
            <label htmlFor={`${ids}-file`} className={pickButton}>
              {pictureIcon}
              Choose one
            </label>
          </div>
        </div>
      ) : null}

      {step ? (
        <p role="status" className="flex items-center gap-2 text-[15px] font-bold text-teal">
          {hourglassIcon}
          {step === "sending" ? "Sending your photo…" : "Tidying it up…"}
        </p>
      ) : null}

      {tiles.length > 0 ? (
        <ul className="flex flex-col gap-3" aria-label="My paper drawings">
          {tiles.map((t, i) => {
            const name = paperName(i, tiles.length);
            const useDrawn = asDrawn.has(t.id) || t.cleaned === null;
            const shown = useDrawn ? t.original : t.cleaned;
            return (
              <li key={t.id} className="flex flex-col gap-2 rounded-2xl border-2 border-line bg-[#FFF9F0] p-2">
                <div className="flex items-center gap-3">
                  {shown ? (
                    // eslint-disable-next-line @next/next/no-img-element -- a blob: URL kept in this tab; next/image doesn't apply
                    <img src={shown} alt={`${name}${useDrawn ? ", as you drew it" : ", tidied up"}`} className="h-[72px] w-[72px] rounded-xl bg-white object-contain" />
                  ) : (
                    <span className="flex h-[72px] w-[72px] items-center justify-center rounded-xl bg-line text-ink-muted">{hourglassIcon}</span>
                  )}
                  <span className="text-[15px] font-bold">
                    {name}
                    {t.checking ? <span className="block text-[14px] font-normal text-ink-muted">Being checked</span> : null}
                  </span>
                </div>
                {!t.checking && t.hasCleaned && t.cleaned && t.original ? (
                  <div role="radiogroup" aria-label={`Which ${name} to use`} className="grid grid-cols-2 gap-2">
                    <button
                      type="button"
                      role="radio"
                      aria-checked={!useDrawn}
                      onClick={() => setAsDrawn((was) => new Set([...was].filter((id) => id !== t.id)))}
                      className={`${button} ${!useDrawn ? "border-teal bg-teal-soft" : ""}`}
                    >
                      Tidied up
                    </button>
                    <button
                      type="button"
                      role="radio"
                      aria-checked={useDrawn}
                      onClick={() => setAsDrawn((was) => new Set(was).add(t.id))}
                      className={`${button} ${useDrawn ? "border-teal bg-teal-soft" : ""}`}
                    >
                      As I drew it
                    </button>
                  </div>
                ) : null}
                {removing ? (
                  t.canRemove ? (
                    <button type="button" onClick={() => onRemove(t.id)} className={`${button} border-error`}>
                      Remove {name}
                    </button>
                  ) : null
                ) : shown ? (
                  <button type="button" disabled={busy} onClick={() => onPlace(t.id, shown)} className={button}>
                    Put it on my page
                  </button>
                ) : null}
              </li>
            );
          })}
        </ul>
      ) : null}

      {anyRemovable ? (
        <button type="button" aria-pressed={removing} disabled={busy} onClick={() => setRemoving((v) => !v)} className={button}>
          {removing ? "Done removing" : "Remove one"}
        </button>
      ) : null}

      {notice ? (
        <p role="status" className="text-[15px] font-bold text-teal">
          {notice}
        </p>
      ) : null}
      {!enabled && tiles.length === 0 ? <p className="text-[14px] text-ink-muted">Photos of paper drawings aren’t open yet.</p> : null}

      {selectedIsPaper ? <PlacedControls onNudge={onNudge} onResize={onResize} onRemove={onRemoveSelected} onDone={onDone} /> : null}
    </section>
  );
}
