import type { ReactNode } from "react";
import { Card } from "./Card";

// A card that opens and closes from its heading (SS-225), for a section most
// visits don't need. It is a native <details>, so it works with a keyboard, a
// screen reader and no JavaScript, and the browser keeps what the parent
// opened. The server decides how it starts: pass `open` when the parent was
// sent to this section, since a closed section would hide the reason.

const focus = "focus-visible:outline-3 focus-visible:outline-offset-4 focus-visible:outline-focus";

interface CollapsibleCardProps {
  /** For links to the section; the heading's ID is made from it. */
  readonly id: string;
  readonly title: string;
  /** One line that says what is inside, shown open or closed. */
  readonly summary: string;
  /** How it starts. Closed unless said otherwise. */
  readonly open?: boolean;
  readonly children: ReactNode;
}

export function CollapsibleCard({ id, title, summary, open = false, children }: CollapsibleCardProps) {
  const headingId = `${id}-h`;
  return (
    <Card id={id} aria-labelledby={headingId} className="scroll-mt-4">
      <details open={open} className="group/card">
        <summary className={`flex min-h-control cursor-pointer list-none items-center justify-between gap-4 rounded-field [&::-webkit-details-marker]:hidden ${focus}`}>
          <span className="flex flex-col gap-1">
            <h2 id={headingId} className="text-[22px] font-semibold">
              {title}
            </h2>
            <span className="leading-relaxed text-ink-muted">{summary}</span>
          </span>
          <svg
            aria-hidden="true"
            viewBox="0 0 24 24"
            className="h-6 w-6 flex-none fill-none stroke-teal stroke-2 transition-transform duration-150 group-open/card:rotate-180 motion-reduce:transition-none"
          >
            <path d="m6 9 6 6 6-6" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        </summary>
        <div className="flex flex-col gap-4 pt-4">{children}</div>
      </details>
    </Card>
  );
}
