import { isTrimId, type TrimId } from "@storybook-studio/book-layout";
import { AccessDeniedError, getBook, InvalidInputError } from "@storybook-studio/db/access";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { SendForApproval } from "@/components/preview/SendForApproval";
import { RefreshingFlipbook } from "@/components/preview/RefreshingFlipbook";
import { currentChild, currentParent } from "@/lib/auth";
import { getBindings } from "@/lib/bindings";
import { loadFlipbookView, type FlipbookView } from "@/lib/preview/flipbookView";

export const metadata: Metadata = { title: "Flipbook preview" };

// Per request: it depends on the session and the book.
export const dynamic = "force-dynamic";

/**
 * Until a format is chosen at checkout, the preview uses the hardcover, as
 * the Preview mockup does. `?trim=softcover_8x8` shows the softcover.
 */
const defaultTrim: TrimId = "hardcover_8_5x8_5";

// A book's flipbook preview (SS-94; Preview board, "Flipbook preview"). The
// actor is the verified session (the kid-mode child first, else the parent);
// the book, its pages and its pictures are read through the policy layer as
// `book.read` and `asset.read`. Someone else's book and a missing one both
// show "not found". `?preflight=1` shows the trim, bleed and safe-area guides.
// Under the book, "Send for approval" (SS-96) moves a draft to review, for a
// grown-up to approve on the print checks.
export default async function BookFlipbookPage({
  params,
  searchParams,
}: {
  readonly params: Promise<{ bookId: string }>;
  readonly searchParams: Promise<{ trim?: string | string[]; preflight?: string | string[]; sent?: string; sendError?: string }>;
}) {
  const { bookId } = await params;
  const actor = (await currentChild()) ?? (await currentParent());
  if (!actor) redirect("/kids");
  const { db, media } = await getBindings();
  const access = { db, actor };

  const query = await searchParams;
  const trim = isTrimId(query.trim) ? query.trim : defaultTrim;
  const preflight = query.preflight === "1";

  let title: string;
  let status: "draft" | "review" | "approved" | "printed";
  let view: FlipbookView;
  try {
    ({ title, status } = await getBook(access, bookId));
    view = await loadFlipbookView(access, media, bookId, trim);
  } catch (error) {
    if (error instanceof AccessDeniedError || error instanceof InvalidInputError) notFound();
    throw error;
  }

  return (
    <div className="min-h-screen bg-paper-kid">
      <main className="mx-auto flex max-w-5xl flex-col gap-4 p-3 font-body text-ink sm:p-6">
        <div className="flex flex-col gap-1">
          <Link href={`/books/${encodeURIComponent(bookId)}/plan`} className="self-start font-bold text-teal">
            Back to the story plan
          </Link>
          <h1 className="text-[28px] font-semibold">{title || "Your book"}</h1>
          <p className="text-ink-muted">Flipbook preview · exactly how it will print</p>
        </div>
        {view.storyPages === 0 ? (
          <p className="rounded-2xl border border-line bg-white p-4 leading-relaxed">This book has no pages yet. Make them from the story plan first.</p>
        ) : (
          <section aria-label="Flipbook preview" className="flex flex-col items-center gap-4 rounded-[22px] bg-[#E9E1D2] p-3 sm:p-5">
            {view.fits ? null : (
              <p className="font-bold text-error">This book has more pages than a printed book can hold. The print checks will say more.</p>
            )}
            <RefreshingFlipbook trim={trim} pages={view.pages} preflight={preflight} picturesExpireInMs={view.picturesExpireInMs} />
          </section>
        )}
        {view.storyPages === 0 ? null : <SendForApproval bookId={bookId} status={status} justSent={query.sent === "1"} failed={query.sendError !== undefined} />}
      </main>
    </div>
  );
}
