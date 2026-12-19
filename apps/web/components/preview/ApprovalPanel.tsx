import type { TrimId } from "@storybook-studio/book-layout";
import { approveBookAction, sendForApprovalAction } from "@/lib/preview/approvalActions";

// The "Grown-up approval" panel on the parent's print checks (SS-96; Preview
// board, "Grown-up approval"). Shown only once the grown-up PIN is open on
// this session; the server action checks the PIN, the words, the print
// checks and that nothing changed, again, before it approves.

export type BookStatus = "draft" | "review" | "approved" | "printed";

/** What each refusal from `approveBookAction` tells the parent. No book content. */
export const approveErrors: Readonly<Record<string, string>> = {
  pin: "Enter your grown-up PIN again to approve.",
  not_looked: "Tick the box to say you’ve looked through all the pages.",
  status: "This book isn’t waiting for approval right now.",
  words: "Something in the words needs a look first. See the list above.",
  print_checks: "A print check needs fixing first. See the list above.",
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
  readonly error: string | null;
}

export function ApprovalPanel({ bookId, status, trim, explicitTrim, ready, printedPages, error }: ApprovalPanelProps) {
  return (
    <section aria-labelledby="approval-h" className="flex flex-col gap-3 rounded-card border-card border-line bg-white p-6">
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
      <StatusBody bookId={bookId} status={status} trim={trim} explicitTrim={explicitTrim} ready={ready} printedPages={printedPages} />
    </section>
  );
}

function StatusBody({ bookId, status, trim, explicitTrim, ready, printedPages }: Omit<ApprovalPanelProps, "error">) {
  if (status === "printed") return <p className="leading-relaxed">This book has been printed.</p>;
  if (status === "approved") {
    return (
      <p role="status" className="leading-relaxed">
        <b>Approved for print.</b> If anything in the book changes, it comes back here for approval.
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
        <button type="submit" className="min-h-control self-start rounded-control border-card border-ink bg-white px-5 font-strong text-ink focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-focus">
          Send for approval
        </button>
      </form>
    );
  }
  if (!ready) {
    return <p className="leading-relaxed">Once the things above are sorted, you can approve this book here.</p>;
  }
  return (
    <form action={approveBookAction} className="flex flex-col gap-3">
      <input type="hidden" name="bookId" value={bookId} />
      <input type="hidden" name="trim" value={trim} />
      <label className="flex cursor-pointer items-start gap-2.5 leading-relaxed">
        <input type="checkbox" name="looked" value="yes" required className="mt-0.5 size-5 flex-none accent-teal" />
        I’ve looked through all {printedPages} pages
      </label>
      <button type="submit" className="min-h-control self-start rounded-control bg-teal px-5 font-strong text-white hover:bg-teal-dark focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-focus">
        Approve for print
      </button>
    </form>
  );
}
