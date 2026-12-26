"use client";

import { useEffect, useRef } from "react";

/**
 * Offers a spelling for one word. It never changes anything on its own: the
 * child taps "Use" or "Keep mine". Not an AI feature, so it doesn't use the
 * violet AI styling (that's for SS-78's word helper).
 */
export function WordHelper({
  word,
  suggestions,
  onUse,
  onKeep,
}: {
  word: string;
  /** Best first. One suggestion is offered plainly; several are offered as choices. */
  suggestions: readonly string[];
  onUse: (replacement: string) => void;
  onKeep: () => void;
}) {
  const firstButton = useRef<HTMLButtonElement>(null);
  useEffect(() => firstButton.current?.focus(), [word, suggestions]);
  const [only] = suggestions;

  return (
    <div
      role="dialog"
      aria-label={`Spelling hint for ${word}`}
      onKeyDown={(e) => {
        if (e.key === "Escape") onKeep();
      }}
      className="flex w-full max-w-[380px] flex-col gap-2.5 rounded-[20px] border-2 border-line bg-white p-3.5 shadow-[0_10px_28px_rgba(30,39,64,.25)]"
    >
      <p className="text-[17px] leading-snug">
        {suggestions.length === 1 && only ? (
          <>
            Storybooks usually spell it <b className="font-story text-[20px]">{only}</b>.
          </>
        ) : suggestions.length > 1 ? (
          <>
            Did you mean one of these? Or keep <b className="font-story text-[20px]">{word}</b>.
          </>
        ) : (
          <>
            We don&apos;t know <b className="font-story text-[20px]">{word}</b>. That&apos;s OK: it can be a
            made-up word.
          </>
        )}
      </p>
      <div className="flex flex-wrap gap-2">
        {suggestions.map((suggestion, i) => (
          <button
            key={suggestion}
            ref={i === 0 ? firstButton : undefined}
            type="button"
            onClick={() => onUse(suggestion)}
            className="min-h-[52px] flex-1 whitespace-nowrap rounded-[14px] bg-teal px-3 text-[16px] font-bold text-white focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-ink"
          >
            Use “{suggestion}”
          </button>
        ))}
        <button
          ref={suggestions.length === 0 ? firstButton : undefined}
          type="button"
          onClick={onKeep}
          className="min-h-[52px] flex-1 rounded-[14px] border-2 border-sand bg-white px-3 text-[16px] font-bold text-ink focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-teal"
        >
          Keep mine
        </button>
      </div>
    </div>
  );
}
