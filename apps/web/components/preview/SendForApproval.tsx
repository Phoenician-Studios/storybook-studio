import { FlashToast } from "@/components/toast/FlashToast";
import { sendForApprovalAction } from "@/lib/preview/approvalActions";

// "Send for approval" under the flipbook (SS-96). Kid-facing: a big button
// with an icon, short words, and where the book is now. Sending only asks a
// grown-up to look; nothing is printed or shared until they approve.

interface SendForApprovalProps {
  readonly bookId: string;
  readonly status: "draft" | "review" | "approved" | "printed";
  readonly justSent: boolean;
  readonly failed: boolean;
}

export function SendForApproval({ bookId, status, justSent, failed }: SendForApprovalProps) {
  return (
    <section aria-label="Grown-up approval" className="flex flex-col items-start gap-2 rounded-2xl border border-line bg-white p-4">
      {status === "review" && justSent ? <FlashToast topic="sent" message="Sent! A grown-up will look at your book." /> : null}
      {status === "draft" ? (
        <form action={sendForApprovalAction} className="flex flex-col items-start gap-2">
          <p className="text-lg leading-relaxed">All done? Send your book to a grown-up to look at.</p>
          <input type="hidden" name="bookId" value={bookId} />
          <input type="hidden" name="from" value="flipbook" />
          <button type="submit" className="inline-flex min-h-12 items-center gap-2 rounded-[14px] bg-teal px-5 text-lg font-bold text-white">
            <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M4 12l16-8-6 16-3-7z" />
            </svg>
            Send for approval
          </button>
          <p role="alert" className="font-bold text-error empty:hidden">
            {failed ? "That didn’t work. Try again." : ""}
          </p>
        </form>
      ) : (
        <p role="status" className="text-lg leading-relaxed">
          {status === "review"
            ? "Your book is waiting for a grown-up to look at it."
            : status === "approved"
              ? "A grown-up approved your book."
              : "Your book has been printed."}
        </p>
      )}
    </section>
  );
}
