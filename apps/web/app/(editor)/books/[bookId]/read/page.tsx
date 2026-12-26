import { AccessDeniedError, InvalidInputError } from "@storybook-studio/db/access";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { AiDemoNotice } from "@/components/ai/AiDemoNotice";
import { BookReader } from "@/components/viewer/BookReader";
import { aiDemoModeOn } from "@/lib/ai/server";
import { currentChild, currentParent } from "@/lib/auth";
import { getBindings } from "@/lib/bindings";
import { loadBookViewerView, type BookViewerView } from "@/lib/viewer/bookViewerView";

export const metadata: Metadata = { title: "Read the book" };

// Per request: it depends on the session and the book.
export const dynamic = "force-dynamic";

const waitingWords = {
  draft: "This book isn’t finished yet. When it is, send it to a grown-up to look at.",
  review: "This book is waiting for a grown-up to look at it. You can read it here once they approve it.",
} as const;

// The web flipbook viewer (SS-102, docs/flipbook-viewer.md): an approved book
// as a flipbook, with optional read-aloud per page. The actor is the verified
// session (the kid-mode child first, else the parent); the book, its pages
// and its pictures are read through the policy layer as `book.read` and
// `asset.read`. Someone else's book and a missing one both show "not found".
// A book that isn't approved (or was changed and went back to review) shows
// no pages, only where it stands. Child-facing: no third-party request, no
// likes, counts or comments, nothing that plays by itself.
export default async function BookReadPage({ params }: { readonly params: Promise<{ bookId: string }> }) {
  const { bookId } = await params;
  const actor = (await currentChild()) ?? (await currentParent());
  if (!actor) redirect("/kids");
  const { db, media } = await getBindings();

  let view: BookViewerView;
  try {
    view = await loadBookViewerView({ db, actor }, media, bookId);
  } catch (error) {
    if (error instanceof AccessDeniedError || error instanceof InvalidInputError) notFound();
    throw error;
  }
  // SS-199: "Demo: synthetic data only" while read-aloud (an AI feature) is offered in AI demo mode.
  const demoNotice = view.state !== "not_approved" && view.readAloud !== null && (await aiDemoModeOn());
  const preview = `/books/${encodeURIComponent(bookId)}/flipbook`;

  return (
    <div className="min-h-screen bg-paper-kid">
      <main className="mx-auto flex max-w-6xl flex-col gap-4 px-4 py-6 font-body text-ink sm:px-8">
        <h1 className="text-[28px] font-semibold">{view.title || "Your book"}</h1>
        {demoNotice ? <AiDemoNotice /> : null}
        {view.state === "not_approved" ? (
          <section aria-label="Not ready to read yet" className="flex flex-col items-start gap-3 rounded-2xl border border-line bg-white p-4">
            <p role="status" className="text-lg leading-relaxed">
              {view.status === "draft" ? waitingWords.draft : waitingWords.review}
            </p>
            <Link href={preview} className="inline-flex min-h-12 items-center rounded-[14px] bg-teal px-5 text-lg font-bold text-white">
              See the flipbook preview
            </Link>
          </section>
        ) : (
          <section aria-label="Flipbook" className="flex flex-col items-center gap-4 rounded-[22px] bg-[#E9E1D2] p-3 sm:p-5">
            <BookReader trim={view.trim} pages={view.pages} picturesExpireInMs={view.picturesExpireInMs} readAloud={view.readAloud} />
          </section>
        )}
      </main>
    </div>
  );
}
