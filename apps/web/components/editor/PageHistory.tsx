import type { PageVersionReason } from "@storybook-studio/db/access";
import { FlashToast } from "@/components/toast/FlashToast";
import Link from "next/link";
import { HearItButton } from "./HearItButton";
import { RestoreVersionButton } from "./RestoreVersionButton";

// Page version history (SS-76, product plan §4 "Version history: restore any
// page, so mistakes are never lost"). Closed, it's one big link; open, it
// lists the page's saved versions, newest first: when, why, the words and the
// child's drawing as they were, and "Go back to this one" for whoever may
// change what differs (from the server: listPageVersions). The child's own
// work is framed in marigold (Foundations board); no version is AI output,
// so none carries the AI label. The restore action checks everything again.

export interface PageVersionItem {
  readonly id: string;
  readonly reason: PageVersionReason;
  /** Relative time, worked out on the server ("5 minutes ago"). */
  readonly when: string;
  readonly text: string;
  /** A signed, short-lived URL of the drawing then, or null if the page had none. */
  readonly imageUrl: string | null;
  readonly canRestore: boolean;
}

const reasons: Record<PageVersionReason, string> = {
  edit: "Saved while you worked",
  before_ai: "Before an AI helper changed the page",
  before_restore: "Before going back",
};

const outcomes: Record<string, string> = {
  ok: "Done! Your page is back the way it was. Changed your mind? The page from just before is at the top of this list.",
  check:
    "Done! Your page is back. Those words may include real private information, so a grown-up will check this page before the book is printed.",
  changed: "Your page changed just now, or already looks like that. Have a look and try again.",
  failed: "That didn’t work. Please try again.",
};

const focus = "focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-ink";

interface Props {
  readonly bookId: string;
  readonly pageId: string;
  readonly number: number;
  /** Null while the panel is closed. */
  readonly versions: readonly PageVersionItem[] | null;
  /** The `restored` outcome from the URL, if any. */
  readonly outcome?: string;
}

export function PageHistory({ bookId, pageId, number, versions, outcome }: Props) {
  const pageUrl = `/books/${encodeURIComponent(bookId)}/pages/${number}`;
  if (versions === null) {
    return (
      <section aria-label="Earlier versions" className="mx-auto mt-6 flex max-w-[720px]">
        <Link
          href={`${pageUrl}?history=1#history`}
          className={`flex min-h-14 items-center gap-2 rounded-[18px] border-2 border-line bg-white px-5 text-[18px] font-bold ${focus}`}
        >
          <span aria-hidden="true">🕘</span> Earlier versions of this page
        </Link>
      </section>
    );
  }
  const message = outcome ? outcomes[outcome] : undefined;
  return (
    <section id="history" aria-labelledby="history-h" className="mx-auto mt-6 flex max-w-[720px] flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 id="history-h" className="font-story text-[24px] font-semibold">
          Earlier versions of this page
        </h2>
        <Link href={pageUrl} className={`flex min-h-14 items-center rounded-[18px] border-2 border-line bg-white px-5 text-[17px] font-bold ${focus}`}>
          Close
        </Link>
      </div>
      {message && outcome === "check" ? (
        <p role="status" className="rounded-2xl bg-white px-4 py-3 text-[17px]">
          {message}
        </p>
      ) : message ? (
        <FlashToast topic="restored" tone={outcome === "failed" || outcome === "changed" ? "error" : "success"} message={message} />
      ) : null}
      <HearItButton text="Earlier versions of this page. You can go back to one. Nothing is lost: the page as it is now is saved first." />
      {versions.length === 0 ? (
        <p className="text-[17px] text-ink-muted">No earlier versions yet. When you change this page, the way it was is saved here.</p>
      ) : (
        <ol className="flex flex-col gap-3">
          {versions.map((v) => (
            <li key={v.id} className="flex flex-col gap-3 rounded-[20px] border-[3px] border-marigold bg-white p-4 sm:flex-row">
              {v.imageUrl ? (
                // eslint-disable-next-line @next/next/no-img-element -- signed, short-lived same-origin URL; next/image optimisation isn't used on Workers
                <img src={v.imageUrl} alt="Your drawing in this version" className="h-32 w-32 flex-none rounded-xl border-2 border-line object-contain" />
              ) : (
                <div className="grid h-32 w-32 flex-none place-items-center rounded-xl border-2 border-dashed border-line text-[15px] text-ink-muted">
                  No drawing
                </div>
              )}
              <div className="flex min-w-0 flex-1 flex-col gap-2">
                <p className="text-[15px] font-bold text-ink-muted">
                  {reasons[v.reason]} · {v.when}
                </p>
                {v.text.trim() ? (
                  <p className="line-clamp-4 font-story text-[20px] leading-snug whitespace-pre-line">{v.text}</p>
                ) : (
                  <p className="text-[17px] text-ink-muted">No words</p>
                )}
                <div className="flex flex-wrap gap-2">
                  {v.text.trim() ? <HearItButton text={v.text} /> : null}
                  {v.canRestore ? <RestoreVersionButton bookId={bookId} number={number} pageId={pageId} versionId={v.id} /> : null}
                </div>
              </div>
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}
