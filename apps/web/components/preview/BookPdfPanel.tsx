import type { BookPdfState } from "@storybook-studio/db/access";
import { RefreshWhilePreparing } from "./RefreshWhilePreparing";

// "Download a PDF" on the parent's print checks (SS-104; product plan §5
// Digital). Shown only to the family's parent with the grown-up PIN open,
// once the book is approved; the server checks all of that again for every
// request and every download. The download link goes through
// /books/<id>/pdf, which signs a fresh 5-minute URL each time. No child
// screen ever shows this.

/** What each refusal from POST /books/<id>/pdf tells the parent. No book content. */
export const pdfErrors: Readonly<Record<string, string>> = {
  pin: "Enter your grown-up PIN again to get the PDF.",
  unavailable: "This book can’t be downloaded right now. It needs to be approved, with nothing waiting to be looked at.",
  rate_limited: "You’ve made a lot of PDFs today. Try again tomorrow.",
  failed: "Something went wrong. Try again.",
};

function megabytes(bytes: number): string {
  return `${Math.max(0.1, bytes / 1_000_000).toFixed(1)} MB`;
}

function DownloadIcon() {
  return (
    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" aria-hidden="true">
      <path d="M12 4v11M7 10l5 5 5-5M5 20h14" />
    </svg>
  );
}

function MakeForm({ bookId, label }: { readonly bookId: string; readonly label: string }) {
  return (
    <form method="post" action={`/books/${bookId}/pdf`}>
      <button type="submit" className="inline-flex min-h-control items-center gap-2 rounded-control border-card border-ink px-5 font-strong">
        <DownloadIcon />
        {label}
      </button>
    </form>
  );
}

export function BookPdfPanel({ bookId, state, error }: { readonly bookId: string; readonly state: BookPdfState; readonly error: string | null }) {
  return (
    <section id="book-pdf" aria-labelledby="book-pdf-h" className="flex flex-col gap-3 rounded-card border border-line bg-white p-6">
      <h2 id="book-pdf-h" className="text-[22px] font-semibold">
        Download a PDF
      </h2>
      <p className="leading-relaxed text-ink-muted">
        A copy of the approved book to read on a screen, for you to keep. Only you can download it, with your grown-up PIN. We delete our copy after 24 hours, or sooner if the book
        changes.
      </p>
      <p role="alert" aria-live="assertive" className="font-strong text-error empty:hidden">
        {error ?? ""}
      </p>
      <Body bookId={bookId} state={state} />
    </section>
  );
}

function Body({ bookId, state }: { readonly bookId: string; readonly state: BookPdfState }) {
  switch (state.kind) {
    case "unavailable":
      return <p className="leading-relaxed">A PDF can be made once this book is approved and nothing in it is waiting to be looked at.</p>;
    case "none":
      return <MakeForm bookId={bookId} label="Make a PDF" />;
    case "failed":
      return (
        <div className="flex flex-col gap-2">
          <p className="leading-relaxed">We couldn’t make the PDF that time.</p>
          <MakeForm bookId={bookId} label="Try again" />
        </div>
      );
    case "preparing":
      return (
        <p role="status" className="leading-relaxed">
          Getting your PDF ready. This page updates by itself; it usually takes under a minute.
          <RefreshWhilePreparing />
        </p>
      );
    case "ready":
      return (
        <div className="flex flex-col gap-2">
          <a href={`/books/${bookId}/pdf`} className="inline-flex min-h-control items-center gap-2 self-start rounded-control bg-teal px-5 font-strong text-white">
            <DownloadIcon />
            Download PDF ({megabytes(state.byteSize)})
          </a>
          <p className="text-sm text-ink-muted">
            Ready until{" "}
            {state.expiresAt.toLocaleString("en-US", {
              dateStyle: "medium",
              timeStyle: "short",
              timeZone: "UTC",
            })}{" "}
            UTC.
          </p>
        </div>
      );
  }
}
