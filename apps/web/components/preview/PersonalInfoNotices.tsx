import type { PersonalInfoSpot } from "@storybook-studio/db/access";
import { keepForPrivatePrintAction } from "@/lib/preview/actions";

// The personal-info notices in the print checks (SS-173; Preview board 9,
// "Print checks"). Each notice names where the filter found personal
// information (field and page, never the words: the flag doesn't store them)
// and, behind the grown-up PIN, offers "Keep it": the words stay in the copy
// printed and shipped to the family. Share links and the gallery never use
// that choice. Parent screen: 44 px targets (the grown-up skin), icon plus words.

const fieldLabels: Record<PersonalInfoSpot["field"], string> = {
  page_text: "A page",
  book_title: "Book title",
  cover_title: "Cover title",
  back_blurb: "Back-cover blurb",
  dedication: "Dedication",
  suggestion: "A suggestion",
};

export function spotLabel(spot: Pick<PersonalInfoSpot, "field" | "pagePosition">): string {
  const position = spot.pagePosition;
  if (spot.field === "page_text") return position === null ? "A page" : `Page ${position + 1}`;
  if (spot.field === "suggestion") return position === null ? fieldLabels.suggestion : `A suggestion on page ${position + 1}`;
  return fieldLabels[spot.field];
}

export const keepNoticeText =
  "may include personal information, like a full name, a school, an address, a phone number or an email. Fine for a family book if you’re happy with it.";
export const keepSharingText = "Keeping it is only for the copy we print and ship to you. Share links and the gallery still need a check.";

export const keepErrors: Record<string, string> = {
  pin: "Enter your grown-up PIN first.",
  changed: "Those words changed since you looked. Have a look again.",
  staff: "Our team is checking this one, so it can’t be kept yet.",
  not_allowed: "This one can’t be kept for print. Our team will check it.",
  failed: "We couldn’t save that. Please try again.",
};

const buttonClass =
  "min-h-control rounded-control border-card border-ink bg-white px-4 font-strong text-ink focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-focus";

function WarningIcon() {
  return (
    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="#6B4300" strokeWidth="2.4" strokeLinecap="round" aria-hidden="true" className="mt-0.5 flex-none">
      <path d="M12 3l10 18H2z" />
      <path d="M12 10v5M12 18v.5" />
    </svg>
  );
}

function CheckIcon() {
  return (
    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="#0B6E6A" strokeWidth="3" strokeLinecap="round" aria-hidden="true" className="mt-0.5 flex-none">
      <path d="M5 12l5 5 9-10" />
    </svg>
  );
}

export function PersonalInfoNotices({
  bookId,
  spots,
  trim,
}: {
  readonly bookId: string;
  readonly spots: readonly PersonalInfoSpot[];
  /** The print format being checked (SS-95), carried back after "Keep it". */
  readonly trim?: string;
}) {
  if (spots.length === 0) return null;
  return (
    <ul className="flex flex-col gap-3">
      {spots.map((spot) => {
        const where = spotLabel(spot);
        const key = `${spot.field}:${spot.pageId ?? ""}`;
        if (spot.keptForPrivatePrint) {
          return (
            <li key={key} className="flex gap-2 rounded-card bg-teal-soft p-3 leading-snug">
              <CheckIcon />
              <span>
                <b>{where}:</b> kept for your printed copy. {keepSharingText}
              </span>
            </li>
          );
        }
        return (
          <li key={key} className="flex flex-col gap-2 rounded-card bg-marigold-soft p-3">
            <p className="flex gap-2 leading-snug">
              <WarningIcon />
              <span>
                <b>{where}</b> {keepNoticeText}
              </span>
            </p>
            {spot.keepable && spot.revision !== null ? (
              <form action={keepForPrivatePrintAction} className="flex flex-wrap items-center gap-2">
                <input type="hidden" name="bookId" value={bookId} />
                {trim ? <input type="hidden" name="trim" value={trim} /> : null}
                <input type="hidden" name="field" value={spot.field} />
                <input type="hidden" name="pageId" value={spot.pageId ?? ""} />
                <input type="hidden" name="revision" value={String(spot.revision)} />
                <button type="submit" className={buttonClass} aria-label={`Keep it: ${where}`}>
                  Keep it
                </button>
                <span className="text-sm text-ink-muted">{keepSharingText}</span>
              </form>
            ) : (
              <p className="text-sm text-ink-muted">Our team will check this before the book is printed.</p>
            )}
          </li>
        );
      })}
    </ul>
  );
}
