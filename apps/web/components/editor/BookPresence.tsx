"use client";

import { ChildAvatar } from "@/components/children/ChildAvatar";
import { usePageInRoom } from "@/lib/bookRoom/BookRoomProvider";
import { presenceLines, presenceSentence, type PresenceLine, type PresenceName } from "@/lib/bookRoom/presence";
import { HearItButton } from "./HearItButton";

// Who else is in the book right now (SS-122, product plan §4 "Live
// co-editing"): "Kid A is on page 4", for two people side by side on two
// devices. Names, avatars and page numbers only: no cursors, no free text, no
// chat, and nothing stored (the room keeps presence with each open socket).
// Avatars and "Hear it" so it doesn't rely on reading alone.

interface Props {
  /** The page this person has open. */
  readonly pageId: string;
  /** Names for the people the room may show (`listBookPeople`). */
  readonly names: readonly PresenceName[];
  /** The book's page IDs and their numbers (1-based). */
  readonly pageNumbers: Readonly<Record<string, number>>;
}

function GrownUpIcon() {
  return (
    <svg width="32" height="32" viewBox="0 0 32 32" aria-hidden="true" focusable="false">
      <circle cx="16" cy="16" r="16" className="fill-teal-soft" />
      <circle cx="16" cy="12" r="5" className="fill-teal-dark" />
      <path d="M7 26c1.5-5 5-7.5 9-7.5s7.5 2.5 9 7.5z" className="fill-teal-dark" />
    </svg>
  );
}

function Person({ line }: { readonly line: PresenceLine }) {
  return (
    <li className="flex items-center gap-2 rounded-full bg-white py-1 pr-4 pl-1 text-[17px]">
      {line.kind === "child" && line.avatar !== null ? <ChildAvatar avatar={line.avatar} size={32} /> : <GrownUpIcon />}
      <span>{presenceSentence(line)}</span>
    </li>
  );
}

export function BookPresence({ pageId, names, pageNumbers }: Props) {
  const state = usePageInRoom(pageId);
  const lines = state?.status === "connected" ? presenceLines(state, names, pageNumbers, pageId) : [];
  // The live region stays in place so a screen reader hears people arrive and leave.
  return (
    <div aria-live="polite" className="mx-auto mb-4 max-w-[720px] empty:hidden">
      {lines.length > 0 ? (
        <section aria-label="Who else is here" className="flex flex-wrap items-center gap-2">
          <ul className="m-0 flex list-none flex-wrap gap-2 p-0">
            {lines.map((line) => (
              <Person key={line.key} line={line} />
            ))}
          </ul>
          <HearItButton text={lines.map((line) => `${presenceSentence(line)}.`).join(" ")} />
        </section>
      ) : null}
    </div>
  );
}
