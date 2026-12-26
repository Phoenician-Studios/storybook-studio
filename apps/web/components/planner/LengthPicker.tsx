"use client";

import { storyPageCounts, type StoryPageCount } from "@storybook-studio/book-layout";
import { plannerFocus } from "./plannerStyles";

const lengths: Readonly<Record<StoryPageCount, { name: string; picture: string }>> = {
  12: { name: "Short", picture: "📗" },
  16: { name: "Medium", picture: "📘" },
  24: { name: "Long", picture: "📚" },
};

/** How long the book is (SS-70): short, medium or long, with one tap. `labelledBy` is the heading that asks. */
export function LengthPicker({ length, onLength, labelledBy }: { length: StoryPageCount; onLength: (length: StoryPageCount) => void; labelledBy: string }) {
  return (
    <div role="group" aria-labelledby={labelledBy} className="grid grid-cols-3 gap-3">
      {storyPageCounts.map((count) => (
        <button
          key={count}
          type="button"
          aria-pressed={length === count}
          onClick={() => onLength(count)}
          className={`flex min-h-[96px] flex-col items-center justify-center gap-1 rounded-[22px] border-[3px] text-[17px] font-bold ${
            length === count ? "border-teal bg-teal-soft" : "border-line bg-paper"
          } ${plannerFocus}`}
        >
          <span aria-hidden="true" className="text-[32px]">
            {lengths[count].picture}
          </span>
          {lengths[count].name}: {count} pages
        </button>
      ))}
    </div>
  );
}
