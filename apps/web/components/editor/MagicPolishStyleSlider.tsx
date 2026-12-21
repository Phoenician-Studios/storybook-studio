"use client";

import type { ReactNode } from "react";
import type { MagicPolishStyle } from "@storybook-studio/db/access";

const focus = "focus-visible:outline-4 focus-visible:outline-offset-3 focus-visible:outline-marigold";

export interface MagicPolishStyleStep {
  readonly style: MagicPolishStyle;
  /** The step's visible name. */
  readonly name: string;
  /** What the step does, shown under the slider and read as its value. */
  readonly hint: string;
  readonly icon: () => ReactNode;
}

/**
 * The slider's three steps, from the "My drawing" end to "Storybook" (SS-85,
 * product plan §3.3a). Each maps to one of SS-83's fixed prompt steps
 * (`close`, `balanced`, `storybook`): the image-edit API has no numeric
 * strength, so these steps are the style-strength setting. The order is the
 * slider's order and must list every style once.
 */
export const magicPolishStyleSteps: readonly MagicPolishStyleStep[] = [
  { style: "close", name: "My drawing", hint: "Just tidier. It still looks hand drawn.", icon: PencilIcon },
  { style: "balanced", name: "A bit of magic", hint: "Smoother lines and fuller colours, still your style.", icon: SparkleIcon },
  { style: "storybook", name: "Storybook", hint: "Like a picture in a printed storybook. Still your drawing.", icon: BookIcon },
];

/** Where the slider starts every time the panel opens: the "My drawing" end. */
export const magicPolishStartStyle: MagicPolishStyle = "close";

/**
 * "How much magic?" (board "7 · Magic Polish"). A native range input, so
 * arrows, Home and End work from the keyboard, with the step's name as its
 * value text. Each step's name and icon sit under it as a 48 px tap target;
 * those are pointer shortcuts for the same input, so they stay out of the tab
 * order and the accessibility tree (the input announces the same thing).
 */
export function MagicPolishStyleSlider({
  value,
  disabled = false,
  onChange,
}: {
  value: MagicPolishStyle;
  disabled?: boolean;
  onChange: (style: MagicPolishStyle) => void;
}) {
  const index = Math.max(
    0,
    magicPolishStyleSteps.findIndex((s) => s.style === value),
  );
  const current = magicPolishStyleSteps[index] ?? magicPolishStyleSteps[0];
  const last = magicPolishStyleSteps.length - 1;
  const pick = (i: number) => {
    const step = magicPolishStyleSteps[i];
    if (step !== undefined && !disabled) onChange(step.style);
  };

  return (
    <div className="flex flex-col gap-2 rounded-2xl bg-ai-soft/50 p-3" data-testid="magic-polish-style">
      <label htmlFor="magic-polish-style" className="text-[17px] font-bold">
        How much magic?
      </label>
      <input
        id="magic-polish-style"
        type="range"
        min={0}
        max={last}
        step={1}
        value={index}
        disabled={disabled}
        aria-valuetext={`${current?.name ?? ""}: ${current?.hint ?? ""}`}
        onChange={(event) => pick(Number(event.currentTarget.value))}
        className={`h-12 w-full cursor-pointer accent-ai disabled:cursor-not-allowed disabled:opacity-60 ${focus}`}
      />
      <div className="grid grid-cols-3 gap-2" aria-hidden="true">
        {magicPolishStyleSteps.map((step, i) => {
          const on = i === index;
          const Icon = step.icon;
          return (
            <button
              key={step.style}
              type="button"
              tabIndex={-1}
              disabled={disabled}
              data-style={step.style}
              data-on={on ? "true" : "false"}
              onClick={() => pick(i)}
              className={`flex min-h-12 min-w-12 items-center gap-2 rounded-[14px] border-2 px-2 text-[16px] font-bold disabled:opacity-60 ${
                i === 0 ? "justify-start" : i === last ? "justify-end" : "justify-center"
              } ${on ? "border-ai bg-white text-ai" : "border-transparent text-ink-muted"}`}
            >
              <Icon />
              <span>{step.name}</span>
            </button>
          );
        })}
      </div>
      <p className="text-[15px] text-ink-muted" data-testid="magic-polish-style-hint">
        {current?.hint}
      </p>
    </div>
  );
}

function PencilIcon() {
  return (
    <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" aria-hidden="true" className="flex-none">
      <path d="M4 20l4-1 11-11-3-3L5 16z" />
    </svg>
  );
}

function SparkleIcon() {
  return (
    <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true" className="flex-none">
      <path d="M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8z" />
    </svg>
  );
}

function BookIcon() {
  return (
    <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true" className="flex-none">
      <path d="M3 5h7a2 2 0 012 2v13a2 2 0 00-2-2H3zM21 5h-7a2 2 0 00-2 2v13a2 2 0 012-2h7z" />
    </svg>
  );
}
