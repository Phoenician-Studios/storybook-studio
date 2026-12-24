import type { ReactNode } from "react";

/**
 * A picture that starts as a pencil sketch and gets its colours when
 * `painted` turns true (SS-228). The same drawing is rendered twice, so
 * there is one set of shapes to keep; the styles are in globals.css, which
 * leaves the colours to appear at once with reduced motion. Decoration only.
 */
export function PaintIn({ art, painted, viewBox, className = "" }: { art: ReactNode; painted: boolean; viewBox: string; className?: string }) {
  const svg = { viewBox, preserveAspectRatio: "xMidYMid slice", className: "absolute inset-0 h-full w-full" } as const;
  return (
    <span aria-hidden="true" data-painted={painted} className={`planner-picture block ${className}`}>
      <svg {...svg} className={`${svg.className} planner-sketch`}>
        {art}
      </svg>
      <svg {...svg} className={`${svg.className} planner-paint`}>
        {art}
      </svg>
    </span>
  );
}
