import type { Metadata } from "next";
import { headers } from "next/headers";
import { notFound } from "next/navigation";
import { BookReader } from "@/components/viewer/BookReader";
import { loadSharedFlipbook } from "@/lib/share/sharedBook";
import { shareVisitFrom } from "@/lib/share/visit";

// A generic title on purpose: chat apps fetch a link's title for a preview,
// and the child's book title must not end up there.
export const metadata: Metadata = { title: "A shared storybook" };

// Per request: a link can be turned off at any moment.
export const dynamic = "force-dynamic";

// What a family share link opens (SS-103, docs/share-links.md): the approved
// book as a flipbook, view-only, with its title and nickname credits. No
// session is read and no cookie is set. The parent's view log gets the minute
// and the kind of device and browser, nothing else (SS-105). No read-aloud (an AI vendor call for
// someone outside the family is an open question), no likes, counts, comments
// or sign-up nudge, and no link into the app. A link that doesn't work, for
// whatever reason, is the same "not found".
export default async function SharedBookPage({ params }: { readonly params: Promise<{ token: string }> }) {
  const { token } = await params;
  const book = await loadSharedFlipbook(token, shareVisitFrom(await headers()));
  if (book === null) notFound();

  return (
    <div className="min-h-screen bg-paper-kid">
      <main className="mx-auto flex max-w-5xl flex-col gap-4 p-3 font-body text-ink sm:p-6">
        <div className="flex flex-col gap-1">
          <h1 className="text-[28px] font-semibold">{book.title || "A family storybook"}</h1>
          {book.creditLine === null ? null : <p className="text-lg leading-relaxed">{book.creditLine}</p>}
        </div>
        <section aria-label="Flipbook" className="flex flex-col items-center gap-4 rounded-[22px] bg-[#E9E1D2] p-3 sm:p-5">
          <BookReader trim={book.trim} pages={book.pages} picturesExpireInMs={book.picturesExpireInMs} readAloud={null} />
        </section>
        <p className="text-base leading-relaxed text-ink-muted">A family shared this book with you privately. Please keep the link to yourself.</p>
      </main>
    </div>
  );
}
