"use client";

import type { Tool } from "@/lib/drawing/types";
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

const toolLabels: Readonly<Record<Tool, string>> = {
  crayon: "Crayon",
  marker: "Marker",
  paint: "Paint",
  eraser: "Eraser",
  fill: "Fill",
  shapes: "Shapes",
  stickers: "Stickers",
  characters: "Characters",
  cutout: "Cut out",
};

const icon = (path: ReactNode) => (
  <svg width="30" height="30" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    {path}
  </svg>
);

const toolIcons: Readonly<Record<Tool, ReactNode>> = {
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
  fill: icon(
    <>
      <path d="M5 11l7-7 7 7-7 7z" />
      <path d="M20 15s2 2.5 2 4a2 2 0 01-4 0c0-1.5 2-4 2-4z" />
    </>,
  ),
  shapes: icon(
    <>
      <circle cx="8" cy="8" r="4.5" />
      <rect x="12" y="12" width="8" height="8" rx="1" />
    </>,
  ),
  stickers: icon(<path d="M12 2l2.6 5.6 6 .7-4.5 4.1 1.3 6L12 15.4 6.6 18.4l1.3-6L3.4 8.3l6-.7z" />),
  // Characters and "Cut out" (SS-75) are picked from the "My characters" panel, not the rail.
  characters: icon(
    <>
      <circle cx="12" cy="7" r="4" />
      <path d="M4 21c1-4.5 4.5-7 8-7s7 2.5 8 7" />
    </>,
  ),
  cutout: icon(
    <>
      <rect x="4" y="4" width="16" height="16" rx="1" strokeDasharray="3 3" />
    </>,
  ),
};

const order: readonly Tool[] = ["crayon", "marker", "paint", "fill", "eraser", "shapes", "stickers"];

/** Drawing tools and colors: beside the page, or above it on a phone. Kid-sized: 74 px tool buttons, 48 px color swatches. */
export function ToolRail({
  tool,
  color,
  onToolChange,
  onColorChange,
  photoOfPaper,
}: {
  tool: Tool;
  color: string;
  onToolChange: (tool: Tool) => void;
  onColorChange: (color: string) => void;
  /** "Photo of paper" (SS-74): opens and closes the paper-drawing panel. Hidden without it. */
  photoOfPaper?: { readonly open: boolean; readonly onToggle: () => void };
}) {
  return (
    <nav aria-label="Drawing tools" className="grid w-full flex-none grid-cols-4 gap-2 rounded-[20px] bg-white p-2.5 md:flex md:w-[120px] md:flex-col">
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
      {photoOfPaper ? (
        <button
          type="button"
          aria-expanded={photoOfPaper.open}
          onClick={photoOfPaper.onToggle}
          className={`flex h-[74px] flex-col items-center justify-center gap-1 rounded-[18px] text-[14px] font-bold text-ink focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-teal ${
            photoOfPaper.open ? "border-[3px] border-teal bg-teal-soft text-teal" : "border-2 border-transparent bg-white"
          }`}
        >
          {icon(
            <>
              <rect x="3" y="6" width="18" height="14" rx="3" />
              <circle cx="12" cy="13" r="3.5" />
              <path d="M9 6l1.5-2h3L15 6" />
            </>,
          )}
          Photo of paper
        </button>
      ) : null}
      <div className="col-span-4 my-1 h-px bg-line" />
      <div role="radiogroup" aria-label="Color" className="col-span-4 grid grid-cols-6 justify-items-center gap-2 md:grid-cols-2">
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
