"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { registerPendingSave } from "@/lib/editor/pendingSaves";
import { noteActionError } from "@/lib/outdatedPage";
import {
  coverGeometry,
  planInterior,
  printSpecs,
  themeIds,
  themes,
  trimIds,
  trimSizes,
  type LayoutId,
  type ThemeId,
  type TrimId,
} from "@storybook-studio/book-layout";
import { PersonalInfoPrompt } from "@/components/editor/PersonalInfoPrompt";
import type { SaveCoverResult, SaveCoverThemeResult } from "@/lib/cover/actions";
import { CoverSpread } from "./CoverSpread";

/** How long typing pauses before the cover is saved. */
export const COVER_SAVE_DELAY_MS = 700;

export interface CoverText {
  readonly title: string;
  readonly backBlurb: string;
  readonly dedication: string;
}

export interface CoverLimits {
  readonly title: number;
  readonly backBlurb: number;
  readonly dedication: number;
}

type SaveState = "saved" | "saving" | "failed";

// Browser spellcheck, autocorrect, autocapitalize and Grammarly off: nothing
// may change the child's words (apps/web/CLAUDE.md).
const childText = {
  spellCheck: false,
  autoCorrect: "off",
  autoCapitalize: "off",
  autoComplete: "off",
  "data-gramm": "false",
  "data-gramm_editor": "false",
  "data-enable-grammarly": "false",
} as const;

const fieldClass =
  "rounded-[12px] border-2 border-field bg-white px-3 py-2 font-story text-[18px] font-normal text-ink focus:border-teal focus:outline-none";

const trimLabels: Readonly<Record<TrimId, string>> = {
  softcover_8x8: "Softcover",
  hardcover_8_5x8_5: "Hardcover",
};

/**
 * The cover designer (SS-91): the front, spine and back cover and the
 * dedication, which prints on the back cover under the blurb. Words are saved as the family types, one save at a time,
 * always the latest; the story-text filter's gentle prompt shows when a save
 * finds personal information. The theme saves as soon as it is picked (SS-200),
 * one save at a time, always the latest. The book size only changes the
 * preview for now: it isn't stored yet.
 */
export function CoverDesigner({
  bookId,
  bookTitle,
  initial,
  limits,
  pageLayouts,
  originalArtCount,
  save,
  initialThemeId,
  saveTheme,
  credits,
  peopleHref,
}: {
  bookId: string;
  /** The book's own title: print uses it when the cover title is empty, so the preview does too. */
  bookTitle: string;
  initial: CoverText;
  limits: CoverLimits;
  /** Each story page's layout, in order: the printed page count (and so the spine) comes from them. */
  pageLayouts: readonly LayoutId[];
  /** How many drawings the "Original art" spread holds when the book prints with it (SS-131, SS-201); 0 without it. */
  originalArtCount: number;
  save: (input: { bookId: string } & CoverText) => Promise<SaveCoverResult>;
  /** The book's saved theme (the default until one is picked). */
  initialThemeId: ThemeId;
  saveTheme: (input: { bookId: string; themeId: ThemeId }) => Promise<SaveCoverThemeResult>;
  /** The book credit, generated from page credits (SS-92, `getBookCredits`); null until a page is credited. */
  credits: string | null;
  /** Where the family's parent reassigns pages; absent for a child, who can't. */
  peopleHref?: string;
}) {
  const [text, setText] = useState<CoverText>(initial);
  const [themeId, setThemeId] = useState<ThemeId>(initialThemeId);
  const [themeState, setThemeState] = useState<SaveState>("saved");
  const [trim, setTrim] = useState<TrimId>("hardcover_8_5x8_5");
  const [state, setState] = useState<SaveState>("saved");
  const [personalInfo, setPersonalInfo] = useState<"none" | "showing" | "dismissed">("none");

  // The same plan and spec the print renderer uses, with the "Original art" spread when the book has it, so the spine matches print.
  const geometry = useMemo(() => {
    const spec = printSpecs[trim];
    return coverGeometry(spec, planInterior(pageLayouts.map((layout) => ({ layout })), spec, { originalArt: originalArtCount }).pages.length);
  }, [trim, pageLayouts, originalArtCount]);
  const theme = themes[themeId];

  const pending = useRef<CoverText | null>(null);
  const running = useRef(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const mounted = useRef(true);
  const pendingTheme = useRef<ThemeId | null>(null);
  const themeRunning = useRef(false);
  const failed = useRef(false);
  const idle = useRef<((ok: boolean) => void)[]>([]);

  async function flush() {
    if (running.current) return;
    running.current = true;
    while (pending.current) {
      const next = pending.current;
      pending.current = null;
      let result: SaveCoverResult = { ok: false, reason: "failed" };
      try {
        result = await save({ bookId, ...next });
      } catch (error) {
        noteActionError(error);
        // Reported below as not saved.
      }
      failed.current = !result.ok;
      if (!mounted.current) continue;
      if (result.ok) setPersonalInfo((was) => (!result.personalInfo ? "none" : was === "dismissed" ? "dismissed" : "showing"));
      setState(pending.current ? "saving" : result.ok ? "saved" : "failed");
    }
    running.current = false;
    for (const done of idle.current.splice(0)) done(!failed.current);
  }

  async function flushTheme() {
    if (themeRunning.current) return;
    themeRunning.current = true;
    while (pendingTheme.current) {
      const next = pendingTheme.current;
      pendingTheme.current = null;
      let result: SaveCoverThemeResult = { ok: false, reason: "failed" };
      try {
        result = await saveTheme({ bookId, themeId: next });
      } catch (error) {
        noteActionError(error);
        // Reported below as not saved.
      }
      if (!mounted.current) continue;
      setThemeState(pendingTheme.current ? "saving" : result.ok ? "saved" : "failed");
    }
    themeRunning.current = false;
  }

  function pickTheme(id: ThemeId) {
    setThemeId(id);
    pendingTheme.current = id;
    setThemeState("saving");
    void flushTheme();
  }

  function change(field: keyof CoverText, value: string) {
    const next = { ...text, [field]: value };
    setText(next);
    pending.current = next;
    setState("saving");
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => void flush(), COVER_SAVE_DELAY_MS);
  }

  // Leaving the page. React's unmount doesn't run when the tab closes or
  // reloads, so the browser's own page events send what's waiting at once,
  // and the browser asks before closing while a save is waiting or running
  // (as SavedPlanner does), so the latest words aren't lost.
  useEffect(() => {
    mounted.current = true;
    const sendNow = () => {
      if (timer.current) clearTimeout(timer.current);
      void flush();
    };
    const onVisibility = () => {
      if (document.visibilityState === "hidden") sendNow();
    };
    const onBeforeUnload = (event: BeforeUnloadEvent) => {
      if (pending.current === null && !running.current && pendingTheme.current === null && !themeRunning.current) return;
      sendNow();
      event.preventDefault();
    };
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("pagehide", sendNow);
    window.addEventListener("beforeunload", onBeforeUnload);
    // Going home waits for the words to land, so the home shows the title (SS-218).
    const unregister = registerPendingSave(() => {
      sendNow();
      if (!running.current) return Promise.resolve(!failed.current);
      return new Promise<boolean>((resolve) => idle.current.push(resolve));
    });
    return () => {
      unregister();
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("pagehide", sendNow);
      window.removeEventListener("beforeunload", onBeforeUnload);
      mounted.current = false;
      sendNow();
    };
    // flush reads refs only; run once per book.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bookId]);

  return (
    <div className="flex flex-col gap-6 lg:flex-row lg:items-start">
      <section aria-labelledby="cover-fields" className="flex w-full flex-none flex-col gap-4 rounded-[20px] border border-line bg-white p-5 lg:w-[340px]">
        <h1 id="cover-fields" className="font-story text-[24px] font-semibold">
          Cover
        </h1>
        <label className="flex flex-col gap-1 text-[16px] font-bold">
          Title
          <input type="text" value={text.title} maxLength={limits.title} onChange={(e) => change("title", e.target.value)} className={fieldClass} {...childText} />
        </label>
        {text.title === "" && bookTitle !== "" ? (
          <p data-testid="title-fallback" className="-mt-2 text-[14px] text-ink-muted">
            With no cover title, the book’s name goes on the cover.
          </p>
        ) : null}
        <div role="group" aria-labelledby="cover-authors" className="flex flex-col gap-1">
          <span id="cover-authors" className="text-[16px] font-bold">
            Authors
          </span>
          <p data-testid="cover-credits" className="flex items-center gap-2 rounded-[10px] bg-[#F4EEE3] px-3 py-2 text-[16px]">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" role="img" aria-label="Locked" className="flex-none text-ink-muted">
              <rect x="5" y="11" width="14" height="10" rx="2" />
              <path d="M8 11V8a4 4 0 0 1 8 0v3" />
            </svg>
            <span className="flex-1">{credits ?? "Made from who makes each page"}</span>
          </p>
          <p className="text-[14px] text-ink-muted">
            Made from who made each page, so it can’t be typed in. To change it,{" "}
            {peopleHref ? (
              <a href={peopleHref} className="font-bold text-teal-dark underline">
                give a page to someone else
              </a>
            ) : (
              "a grown-up gives a page to someone else"
            )}
            .
          </p>
        </div>
        <label className="flex flex-col gap-1 text-[16px] font-bold">
          Back-cover blurb
          <textarea rows={4} value={text.backBlurb} maxLength={limits.backBlurb} onChange={(e) => change("backBlurb", e.target.value)} className={`${fieldClass} resize-none`} {...childText} />
        </label>
        <label className="flex flex-col gap-1 text-[16px] font-bold">
          Dedication
          <textarea rows={2} value={text.dedication} maxLength={limits.dedication} onChange={(e) => change("dedication", e.target.value)} className={`${fieldClass} resize-none`} {...childText} />
        </label>
        <fieldset className="m-0 border-0 p-0">
          <legend className="mb-2 p-0 text-[16px] font-bold">Theme</legend>
          <div className="flex flex-wrap gap-2">
            {themeIds.map((id) => (
              <button
                key={id}
                type="button"
                aria-label={themes[id].name}
                aria-pressed={id === themeId}
                onClick={() => pickTheme(id)}
                className="h-12 w-12 rounded-[12px] border-[3px] border-white focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-ink aria-pressed:shadow-[0_0_0_3px_#0B6E6A]"
                style={{ background: themes[id].coverColor }}
              />
            ))}
          </div>
        </fieldset>
        <fieldset className="m-0 border-0 p-0">
          <legend className="mb-2 p-0 text-[16px] font-bold">Book size</legend>
          <div className="flex gap-2">
            {trimIds.map((id) => (
              <button
                key={id}
                type="button"
                aria-pressed={id === trim}
                onClick={() => setTrim(id)}
                className="min-h-12 flex-1 rounded-[12px] border-2 border-line bg-white px-3 text-[15px] font-bold text-ink aria-pressed:border-teal aria-pressed:bg-teal-soft aria-pressed:text-teal-dark"
              >
                {trimLabels[id]} {trimSizes[id].widthIn} × {trimSizes[id].heightIn} in
              </button>
            ))}
          </div>
        </fieldset>
        <p role="status" aria-live="polite" className="text-[15px] text-ink-muted">
          {state === "failed"
            ? "Not saved yet. Your words are still here, and your next change tries again."
            : themeState === "failed"
              ? "The theme didn’t save. Tap it again to try once more."
              : state === "saving" || themeState === "saving"
                ? "Saving…"
                : "Saved"}
        </p>
        {personalInfo === "showing" ? <PersonalInfoPrompt onDismiss={() => setPersonalInfo("dismissed")} /> : null}
      </section>

      <section aria-labelledby="cover-preview" className="flex min-w-0 flex-1 flex-col gap-4 rounded-[22px] bg-[#E9E1D2] p-5">
        <h2 id="cover-preview" className="font-story text-[20px] font-semibold">
          Back, spine and front
        </h2>
        <CoverSpread
          geometry={geometry}
          theme={theme}
          title={text.title || bookTitle}
          byline={credits}
          backBlurb={text.backBlurb}
          dedication={text.dedication}
        />
        <p className="text-[14px] text-ink-muted">
          Dashed lines show where the cover is cut and folded. The spine width is a best guess until the printer is chosen.
        </p>
      </section>
    </div>
  );
}
