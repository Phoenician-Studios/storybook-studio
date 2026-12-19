import { listReviewQueue } from "@storybook-studio/db/access";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { getBindings } from "@/lib/bindings";
import { categoryLabels, fieldLabels, holdLabels, openDecisionLabels, refusalLabels, sourceLabels, when } from "@/lib/staff/labels";
import { currentStaff } from "@/lib/staff/session";

export const metadata: Metadata = { title: "Review queue" };

// Per request: it depends on the staff session and the queue.
export const dynamic = "force-dynamic";

const linkClass = "inline-flex min-h-control items-center rounded-control border-card border-ink bg-white px-4 font-strong";

// The staff review queue (SS-110): open moderation flags, held books and
// flagged print orders. IDs, categories, fields and times only; a book's
// words are shown only on the item page, on demand, and every view is
// audited. The queue view itself is audited too (listReviewQueue).
export default async function ReviewQueuePage({ searchParams }: { searchParams: Promise<{ decided?: string; error?: string }> }) {
  const staff = await currentStaff();
  if (staff === null) notFound();
  const { decided, error } = await searchParams;
  const { db } = await getBindings();
  const queue = await listReviewQueue({ db, actor: staff });

  return (
    <main className="mx-auto flex max-w-4xl flex-col gap-6 p-8">
      <h1 className="text-2xl font-semibold">Review queue</h1>
      {decided === "1" ? (
        <p role="status" className="rounded-card border border-line bg-white p-4 font-strong">
          Decision saved.
        </p>
      ) : null}
      {error !== undefined ? (
        <p role="alert" className="rounded-card border border-error bg-white p-4 font-strong text-error">
          {refusalLabels[error] ?? refusalLabels.failed}
        </p>
      ) : null}

      <section aria-labelledby="flags-h" className="flex flex-col gap-3">
        <h2 id="flags-h" className="text-xl font-semibold">
          Open flags ({queue.flags.length})
        </h2>
        {queue.flags.length === 0 ? <p>No open flags.</p> : null}
        <ul className="flex flex-col gap-3">
          {queue.flags.map((f) => (
            <li key={f.flagId} className="flex flex-wrap items-center justify-between gap-3 rounded-card border border-line bg-white p-4">
              <div className="flex flex-col gap-1">
                <span className="font-strong">
                  {categoryLabels[f.category] ?? f.category} · {sourceLabels[f.source] ?? f.source}
                </span>
                <span className="text-sm text-ink-muted">
                  {f.field !== null ? (fieldLabels[f.field] ?? f.field) : "No text field"}
                  {f.pagePosition !== null ? ` · page ${f.pagePosition + 1}` : ""} · flagged {when(f.flaggedAt)}
                </span>
                {f.decision !== null ? (
                  <span className="text-sm font-strong">
                    {openDecisionLabels[f.decision] ?? f.decision}
                    {f.escalatedByMe ? " by you: someone else must close it" : ""}
                    {f.changedSinceDecision ? " · words changed since: ready to look again" : ""}
                  </span>
                ) : null}
                {f.keptForPrivatePrint ? <span className="text-sm font-strong">Parent kept it for a private print (still held for sharing)</span> : null}
                {f.legalHold ? <span className="text-sm font-strong">Family on legal hold</span> : null}
              </div>
              <Link className={linkClass} href={`/admin/review/flag/${encodeURIComponent(f.flagId)}`}>
                Review
              </Link>
            </li>
          ))}
        </ul>
      </section>

      <section aria-labelledby="held-h" className="flex flex-col gap-3">
        <h2 id="held-h" className="text-xl font-semibold">
          Held books ({queue.heldBooks.length})
        </h2>
        {queue.heldBooks.length === 0 ? <p>No held books.</p> : null}
        <ul className="flex flex-col gap-3">
          {queue.heldBooks.map((b) => (
            <li key={b.bookId} className="flex flex-wrap items-center justify-between gap-3 rounded-card border border-line bg-white p-4">
              <div className="flex flex-col gap-1">
                <span className="font-strong">{holdLabels[b.hold] ?? b.hold}</span>
                <span className="text-sm text-ink-muted">Held since {when(b.heldSince)}</span>
                {b.twoReviewers ? (
                  <span className="text-sm font-strong">
                    Two reviewers needed{b.awaitingEscalation ? " · escalate first" : b.heldByMe ? " · you set it: someone else must lift it" : ""}
                  </span>
                ) : null}
                {b.legalHold ? <span className="text-sm font-strong">Family on legal hold</span> : null}
              </div>
              <Link className={linkClass} href={`/admin/review/book/${encodeURIComponent(b.bookId)}`}>
                Review
              </Link>
            </li>
          ))}
        </ul>
      </section>

      <section aria-labelledby="print-h" className="flex flex-col gap-3">
        <h2 id="print-h" className="text-xl font-semibold">
          Flagged print orders ({queue.printJobs.length})
        </h2>
        {queue.printJobs.length === 0 ? <p>No flagged print orders.</p> : null}
        <ul className="flex flex-col gap-3">
          {queue.printJobs.map((j) => (
            <li key={j.printJobId} className="flex flex-wrap items-center justify-between gap-3 rounded-card border border-line bg-white p-4">
              <div className="flex flex-col gap-1">
                <span className="font-strong">{j.reason === "preflight_failed" ? "Print file failed its checks" : "Book has an open flag or a hold"}</span>
                <span className="text-sm text-ink-muted">
                  Print job status: {j.status} · queued {when(j.queuedAt)}
                </span>
              </div>
              <Link className={linkClass} href={`/admin/review/book/${encodeURIComponent(j.bookId)}`}>
                Review the book
              </Link>
            </li>
          ))}
        </ul>
      </section>
    </main>
  );
}
