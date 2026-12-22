import type { TrimId } from "@storybook-studio/book-layout";
import { approveBookAction, sendForApprovalAction } from "@/lib/preview/approvalActions";
import { bookPreviewPathFor, withQueryParam } from "@/lib/grownUp/paths";
import { originalArtPagesText } from "@/lib/preview/originalArtChoice";
import { Button, ButtonLink } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";

// The "Grown-up approval" panel on the parent's print checks (SS-96; Preview
// board, "Grown-up approval"). Shown only once the grown-up PIN is open on
// this session; the server action checks the PIN, the words, the print
// checks and that nothing changed, again, before it approves.
//
// While the book waits for approval, it offers the "Original art" spread
// (SS-131) when some pages print an AI version: adding it or leaving it out
// reloads the page with the print checks run that way (`?art=1`, `?art=0`),
// and the approval stores the choice the checks showed.

export type BookStatus = "draft" | "review" | "approved" | "printed";

/** What each refusal from `approveBookAction` tells the parent. No book content. */
export const approveErrors: Readonly<Record<string, string>> = {
  pin: "Enter your grown-up PIN again to approve.",
  not_looked: "Tick the box to say you’ve looked through all the pages.",
  status: "This book isn’t waiting for approval right now.",
  words: "Something in the words needs a look first. See the list above.",
  print_checks: "A print check needs fixing first. See the list above.",
  pictures: "Our safety check noticed something in a picture you haven’t been shown yet. Look at the pictures above, then approve again.",
  changed: "The book changed while you were approving it. Have another look, then approve again.",
  failed: "Something went wrong. Try again.",
};

/** What each refusal from `sendForApprovalAction` says. */
export const sendErrors: Readonly<Record<string, string>> = {
  printed: "This book has already been printed.",
  failed: "Something went wrong. Try again.",
};

interface ApprovalPanelProps {
  readonly bookId: string;
  readonly status: BookStatus;
  /** The format the print checks above are for; approval is for this one. */
  readonly trim: TrimId;
  /** The format in the page's address, if any, so the forms come back to it. */
  readonly explicitTrim: TrimId | undefined;
  /** The words clear the release check and the print checks have no blocking issue. */
  readonly ready: boolean;
  readonly printedPages: number;
  /** Whether the print checks above include the "Original art" spread: the choice the approval stores. */
  readonly originalArt: boolean;
  /** The story pages the spread would show (the pages that print an AI version); empty: nothing to offer. */
  readonly originalArtPages: readonly number[];
  /** The noted pictures (SS-205) this page shows the parent above the panel; the approval says they were shown. */
  readonly shownNotedPictures: readonly string[];
  readonly error: string | null;
}

export function ApprovalPanel({ bookId, status, trim, explicitTrim, ready, printedPages, originalArt, originalArtPages, shownNotedPictures, error }: ApprovalPanelProps) {
  return (
    <Card aria-labelledby="approval-h">
      <div className="flex items-center gap-2.5">
        <svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" className="text-teal" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M12 3l8 3v6c0 5-3.5 8-8 9-4.5-1-8-4-8-9V6z" />
          <path d="M8.5 12l2.5 2.5 4.5-5" />
        </svg>
        <h2 id="approval-h" className="text-[22px] font-semibold">
          Grown-up approval
        </h2>
      </div>
      <p className="leading-relaxed text-ink-muted">
        Nothing is printed or shared until a parent approves. Everyone on the book can keep editing after you approve; any change asks again.
      </p>
      <p role="alert" aria-live="assertive" className="font-strong text-error empty:hidden">
        {error ?? ""}
      </p>
      <StatusBody
        bookId={bookId}
        status={status}
        trim={trim}
        explicitTrim={explicitTrim}
        ready={ready}
        printedPages={printedPages}
        originalArt={originalArt}
        originalArtPages={originalArtPages}
        shownNotedPictures={shownNotedPictures}
      />
    </Card>
  );
}

function StatusBody({ bookId, status, trim, explicitTrim, ready, printedPages, originalArt, originalArtPages, shownNotedPictures }: Omit<ApprovalPanelProps, "error">) {
  if (status === "printed") return <p className="leading-relaxed">This book has been printed.</p>;
  if (status === "approved") {
    return (
      <p role="status" className="leading-relaxed">
        <b>Approved for print.</b> {originalArt ? "It ends with the Original art spread. " : ""}If anything in the book changes, it comes back here for approval.
      </p>
    );
  }
  if (status === "draft") {
    return (
      <form action={sendForApprovalAction} className="flex flex-col gap-2">
        <p className="leading-relaxed">This book hasn’t been sent for approval yet. Your child can send it from the flipbook, or you can send it now.</p>
        <input type="hidden" name="bookId" value={bookId} />
        <input type="hidden" name="from" value="preview" />
        {explicitTrim ? <input type="hidden" name="trim" value={explicitTrim} /> : null}
        <Button type="submit" variant="secondary" className="self-start">
          Send for approval
        </Button>
      </form>
    );
  }
  const art = originalArtPages.length > 0 ? <OriginalArtChoice bookId={bookId} explicitTrim={explicitTrim} originalArt={originalArt} pages={originalArtPages} /> : null;
  if (!ready) {
    return (
      <>
        {art}
        <p className="leading-relaxed">Once the things above are sorted, you can approve this book here.</p>
      </>
    );
  }
  return (
    <form action={approveBookAction} className="flex flex-col gap-3">
      {art}
      <input type="hidden" name="bookId" value={bookId} />
      <input type="hidden" name="trim" value={trim} />
      <input type="hidden" name="originalArt" value={originalArt && originalArtPages.length > 0 ? "yes" : "no"} />
      {shownNotedPictures.map((id) => (
        <input key={id} type="hidden" name="notedPicture" value={id} />
      ))}
      <label className="flex cursor-pointer items-start gap-2.5 leading-relaxed">
        <input type="checkbox" name="looked" value="yes" required className="mt-0.5 size-5 flex-none accent-teal" />
        I’ve looked through all {printedPages} pages
      </label>
      <Button type="submit" className="self-start">
        Approve for print
      </Button>
    </form>
  );
}

/**
 * The "Original art" spread (SS-131; product plan §3.3a): two pages at the
 * back with the child's first drawing for each page that prints an AI
 * version. Links, not a checkbox, so the print checks above always match what
 * the approval stores.
 */
function OriginalArtChoice({
  bookId,
  explicitTrim,
  originalArt,
  pages,
}: {
  readonly bookId: string;
  readonly explicitTrim: TrimId | undefined;
  readonly originalArt: boolean;
  readonly pages: readonly number[];
}) {
  const here = bookPreviewPathFor(bookId, explicitTrim);
  if (here === null) return null;
  const flipbook = withQueryParam(explicitTrim ? `/books/${bookId}/flipbook?trim=${explicitTrim}` : `/books/${bookId}/flipbook`, "art", "1");
  return (
    <section aria-labelledby="original-art-h" className="flex flex-col gap-2 border-t border-line pt-4">
      <h3 id="original-art-h" className="font-strong">
        Original art spread
      </h3>
      <p className="leading-relaxed text-ink-muted">
        {originalArtPagesText(pages)} {pages.length === 1 ? "prints" : "print"} an AI helper’s version of your child’s drawing. You can end the book with two pages of their first drawings, each labelled with its page.
      </p>
      {originalArt ? (
        <>
          <p className="leading-relaxed">
            <b>Added.</b> The print checks above include it.
          </p>
          <div className="flex flex-wrap gap-2">
            <ButtonLink variant="secondary" href={withQueryParam(here, "art", "0")}>
              Leave it out
            </ButtonLink>
            <ButtonLink variant="quiet" href={flipbook}>
              See it in the flipbook
            </ButtonLink>
          </div>
        </>
      ) : (
        <ButtonLink variant="secondary" href={withQueryParam(here, "art", "1")} className="self-start">
          Add it and check again
        </ButtonLink>
      )}
    </section>
  );
}
