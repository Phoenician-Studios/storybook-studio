"use client";

const focus = "focus-visible:outline-4 focus-visible:outline-offset-3 focus-visible:outline-marigold";

export interface ScribeChoice {
  readonly childProfileId: string;
  readonly nickname: string;
}

/**
 * Scribe mode (SS-72, product plan §3.2): on a co-authored book, the
 * family's parent writes or dictates a page's words while the child tells
 * the story, and the words are credited to the child. A grown-up screen in
 * a parent session only. The server decides the credit (`page.scribe`):
 * this only says who the parent is writing for.
 *
 * A page whose words are already a grown-up's stays theirs: credits can't
 * be edited, so the parent reassigns the page first (the book's people).
 *
 * Not designed in the mockups: built from the Foundations board's buttons.
 */
export function ScribePanel({
  choices,
  selected,
  onSelect,
  lockedToOther,
  busy = false,
}: {
  choices: readonly ScribeChoice[];
  selected: string | null;
  onSelect: (childProfileId: string | null) => void;
  lockedToOther: boolean;
  /** Saving the words written so far before the choice changes. */
  busy?: boolean;
}) {
  return (
    <section aria-labelledby="scribe-heading" className="flex max-w-xl flex-col gap-3 rounded-3xl bg-white p-4 text-ink">
      <h2 id="scribe-heading" className="font-story text-[20px] font-semibold">
        Writing for a child
      </h2>
      {lockedToOther ? (
        <p className="text-[16px]">
          The words on this page are credited to someone else. Your words are kept as an edit to their page. To write it for a child, change who wrote this page on the book’s people page first.
        </p>
      ) : (
        <>
          <p className="text-[16px]">
            Your child tells the story and you type or say it for them. Choose them before you start: the words on this page are then credited to them, not
            to you.
          </p>
          <div role="radiogroup" aria-labelledby="scribe-heading" className="flex flex-wrap gap-2">
            <button
              type="button"
              role="radio"
              aria-checked={selected === null}
              onClick={() => onSelect(null)}
              disabled={busy}
              className={`min-h-12 rounded-[14px] border-2 px-4 text-[17px] font-bold ${selected === null ? "border-teal bg-teal-soft text-teal-dark" : "border-sand bg-white"} ${focus}`}
            >
              My own words
            </button>
            {choices.map((c) => (
              <button
                key={c.childProfileId}
                type="button"
                role="radio"
                aria-checked={selected === c.childProfileId}
                onClick={() => onSelect(c.childProfileId)}
                disabled={busy}
                className={`min-h-12 rounded-[14px] border-2 px-4 text-[17px] font-bold ${selected === c.childProfileId ? "border-teal bg-teal-soft text-teal-dark" : "border-sand bg-white"} ${focus}`}
              >
                For {c.nickname}
              </button>
            ))}
          </div>
        </>
      )}
    </section>
  );
}
