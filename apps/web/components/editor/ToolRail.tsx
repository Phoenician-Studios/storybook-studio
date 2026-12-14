"use client";

import type { BrushTool } from "@/lib/drawing/types";
import type { ReactNode } from "react";

/** The crayon colors from the Editor mockup. */
export const crayonColors = [
  { name: "Green", value: "#3E8A33" },
  { name: "Yellow", value: "#F4B23E" },
  { name: "Orange", value: "#E8613C" },
  { name: "Blue", value: "#2C6FA3" },
  { name: "Purple", value: "#5B3FB8" },
  { name: "Black", value: "#1E2740" },
] as const;

const toolLabels: Readonly<Record<BrushTool, string>> = {
  crayon: "Crayon",
  marker: "Marker",
  paint: "Paint",
  eraser: "Eraser",
};

const icon = (path: ReactNode) => (
  <svg width="30" height="30" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    {path}
  </svg>
);

const toolIcons: Readonly<Record<BrushTool, ReactNode>> = {
  crayon: icon(
    <>
      <path d="M14 4l6 6-9 9H5v-6z" />
      <path d="M12 6l6 6" />
    </>,
  ),
  marker: icon(<path d="M16 3l5 5-11 11-6 1 1-6z" />),
  paint: icon(<path d="M12 3c3 4 6 7.5 6 11a6 6 0 01-12 0c0-3.5 3-7 6-11z" />),
  eraser: icon(
    <>
      <path d="M16 4l5 5-10 10H6l-3-3z" />
      <path d="M11 19h9" />
    </>,
  ),
};

const order: readonly BrushTool[] = ["crayon", "marker", "paint", "eraser"];

/** Drawing tools and colors. Kid-sized: 74 px tool buttons, 48 px color swatches. */
export function ToolRail({
  tool,
  color,
  onToolChange,
  onColorChange,
}: {
  tool: BrushTool;
  color: string;
  onToolChange: (tool: BrushTool) => void;
  onColorChange: (color: string) => void;
}) {
  return (
    <nav aria-label="Drawing tools" className="flex w-[120px] flex-none flex-col gap-2 rounded-[20px] bg-white p-2.5">
      {order.map((t) => {
        const selected = t === tool;
        return (
          <button
            key={t}
            type="button"
            aria-pressed={selected}
            onClick={() => onToolChange(t)}
            className={`flex h-[74px] flex-col items-center justify-center gap-1 rounded-[18px] text-[14px] font-bold text-ink focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-teal ${
              selected ? "border-[3px] border-teal bg-teal-soft text-teal" : "border-2 border-transparent bg-white"
            }`}
          >
            {toolIcons[t]}
            {toolLabels[t]}
          </button>
        );
      })}
      <div className="my-1 h-px bg-line" />
      <div role="radiogroup" aria-label="Color" className="grid grid-cols-2 justify-items-center gap-2">
        {crayonColors.map((c) => {
          const checked = c.value === color;
          return (
            <button
              key={c.value}
              type="button"
              role="radio"
              aria-checked={checked}
              aria-label={c.name}
              onClick={() => onColorChange(c.value)}
              className="h-12 w-12 rounded-full focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-teal"
              style={{
                background: c.value,
                border: checked ? "4px solid #fff" : "none",
                boxShadow: checked ? "0 0 0 3px #1E2740" : "none",
              }}
            />
          );
        })}
      </div>
    </nav>
  );
}
