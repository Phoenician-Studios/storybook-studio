import type { ReactNode } from "react";
import type { BoardColumn } from "@/lib/planner/explorer-plan";

// The scenes that start as a pencil sketch and get their colours from the
// writer's own answers (SS-228, PaintIn.tsx). They never read the words: the
// same picture is painted whatever is written. Card scenes are 320 x 140, plot
// scenes 320 x 120.

const rays = Array.from({ length: 12 }, (_, i) => i * 30);

export const spotlightArt: ReactNode = (
  <>
    <rect width="320" height="140" className="fill-marigold" />
    {rays.map((turn) => (
      <path key={turn} d="M160 70L142 -170H178z" transform={`rotate(${turn} 160 70)`} className="fill-marigold-soft" />
    ))}
    <circle cx="160" cy="70" r="56" className="fill-coral" />
    <circle cx="160" cy="70" r="47" className="fill-white" />
    <path d="M66 26l4 9 10 1-8 7 3 10-9-6-9 6 3-10-8-7 10-1zM254 84l4 9 10 1-8 7 3 10-9-6-9 6 3-10-8-7 10-1z" className="fill-teal" />
  </>
);

/** The sky over the setting: sun and moon, because it can happen at any time. */
export const skyArt: ReactNode = (
  <>
    <rect width="320" height="140" className="fill-cover-sky" />
    <path d="M200 0h120v140H140z" className="fill-cover-night" />
    <circle cx="80" cy="36" r="19" className="fill-marigold" />
    <path d="M250 16a19 19 0 100 36 23 23 0 010-36z" className="fill-marigold" />
    <path d="M206 40l2 5 5 .4-4 3.4 1.4 5-4.4-2.8-4.4 2.8 1.4-5-4-3.4 5-.4zM268 62l2 5 5 .4-4 3.4 1.4 5-4.4-2.8-4.4 2.8 1.4-5-4-3.4 5-.4z" className="fill-white" />
    <path d="M122 44a8 8 0 010-16 12 12 0 0122-4 10 10 0 0116 8 6 6 0 01-2 12z" className="fill-white" />
  </>
);

export const landArt: ReactNode = (
  <>
    <path d="M0 98l52-38 38 28 44-44 58 50 40-26 88 44v28H0z" className="fill-cover-lagoon" />
    <path d="M0 112c50-22 104-20 160-6s110 8 160-6v40H0z" className="fill-[#7fb069]" />
    <path d="M150 140c8-14 46-12 40-22-4-6-24-4-22-12h8c2 6 26 6 28 14 2 10-20 10-24 20z" className="fill-cover-sky" />
    {[52, 74, 248, 272].map((x, i) => (
      <g key={x}>
        <path d={`M${x} ${i % 2 ? 118 : 124}v12`} data-line="" className="fill-none stroke-[#8a5a34]" strokeWidth="4" />
        <path d={`M${x} ${i % 2 ? 82 : 92}l12 36h-24z`} className="fill-teal" />
      </g>
    ))}
    <path d="M100 116l14-12 14 12v16h-28z" className="fill-paper" />
    <path d="M96 118l18-17 18 17-3 3-15-13-15 13z" className="fill-coral" />
  </>
);

/** One trail across the three scenes: it leaves each one at the height it enters the next. */
export const plotArt: Readonly<Record<BoardColumn, ReactNode>> = {
  beginning: (
    <>
      <rect width="320" height="120" className="fill-[#fbdca6]" />
      <circle cx="104" cy="72" r="32" className="fill-coral" />
      <path d="M0 82c60-26 120-22 180-8s100 8 140-2v48H0z" className="fill-[#9cc584]" />
      <path d="M0 104c70-14 200-4 320-14v30H0z" className="fill-[#7fb069]" />
      <path d="M46 108c40 6 60-14 104-12s70 14 170 4" data-line="" className="fill-none stroke-paper" strokeWidth="7" strokeDasharray="1 13" strokeLinecap="round" />
      <path d="M46 106V54" data-line="" className="fill-none stroke-[#8a5a34]" strokeWidth="6" strokeLinecap="round" />
      <path d="M28 54h36l10 9-10 9H28z" className="fill-marigold" />
      <path d="M230 56a8 8 0 010-16 12 12 0 0122-4 10 10 0 0116 8 6 6 0 01-2 12z" className="fill-white" />
    </>
  ),
  middle: (
    <>
      <rect width="320" height="120" className="fill-cover-sky" />
      <path d="M20 104l70-78 44 50 34-36 92 64z" className="fill-cover-lagoon" />
      <path d="M90 26l20 23-10-1-8 8-9-8-9 4z" className="fill-white" />
      <path d="M0 92c60-10 110-6 170 0s110 0 150-6v34H0z" className="fill-teal" />
      <path d="M0 100c50-5 60 10 112 4s50-14 92-12 60 12 116 8" data-line="" className="fill-none stroke-paper" strokeWidth="7" strokeDasharray="1 13" strokeLinecap="round" />
      <path d="M222 48a11 11 0 010-22 17 17 0 0131-6 14 14 0 0123 11 9 9 0 01-3 17z" className="fill-cover-night" />
      <path d="M248 52l-10 16h9l-5 14 16-20h-9l5-10z" className="fill-marigold" />
    </>
  ),
  end: (
    <>
      <rect width="320" height="120" className="fill-cover-night" />
      <path d="M58 16a19 19 0 100 36 23 23 0 010-36z" className="fill-marigold" />
      <path d="M118 28l2 5 5 .4-4 3.4 1.4 5-4.4-2.8-4.4 2.8 1.4-5-4-3.4 5-.4zM284 24l2 5 5 .4-4 3.4 1.4 5-4.4-2.8-4.4 2.8 1.4-5-4-3.4 5-.4zM166 14l1.4 3.6 3.6.3-2.8 2.4 1 3.6-3.2-2-3.2 2 1-3.6-2.8-2.4 3.6-.3z" className="fill-white" />
      <path d="M130 120c20-46 70-60 110-56 40 2 60 24 80 30v26z" className="fill-cover-lagoon" />
      <path d="M0 92c50-8 150 2 320 8v20H0z" className="fill-[#4f8f6b]" />
      <path d="M0 100c60-4 96 10 140 2s60-20 84-32" data-line="" className="fill-none stroke-paper" strokeWidth="7" strokeDasharray="1 13" strokeLinecap="round" />
      <path d="M230 66V22" data-line="" className="fill-none stroke-paper" strokeWidth="5" strokeLinecap="round" />
      <path d="M232 22c14-6 20 6 36 0v22c-16 6-22-6-36 0z" className="fill-coral" />
    </>
  ),
};
