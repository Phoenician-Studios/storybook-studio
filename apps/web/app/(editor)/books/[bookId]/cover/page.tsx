import {
  AccessDeniedError,
  getBookCredits,
  getCover,
  maxBackBlurbLength,
  maxCoverTitleLength,
  maxDedicationLength,
  type BookCreditsView,
  type CoverView,
} from "@storybook-studio/db/access";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { CoverDesigner } from "@/components/cover/CoverDesigner";
import { currentChild, currentParent } from "@/lib/auth";
import { getBindings } from "@/lib/bindings";
import { saveCoverTextAction, saveCoverThemeAction } from "@/lib/cover/actions";

export const metadata: Metadata = { title: "Cover" };

// Per request: it depends on the session.
export const dynamic = "force-dynamic";

// One book's cover designer (SS-91). The actor is the verified session (the
// kid-mode child first, else the parent); the cover is read through the
// policy layer as the book (`book.read`), and the words and the theme (SS-200)
// are saved as `book.update` by the server actions. The authors line comes
// from page credits (SS-92) and can't be edited here. Someone else's book and
// a missing one both show "not found".
export default async function BookCoverPage({ params }: { params: Promise<{ bookId: string }> }) {
  const { bookId } = await params;
  const actor = (await currentChild()) ?? (await currentParent());
  if (!actor) redirect("/kids");
  const { db } = await getBindings();
  let cover: CoverView;
  let credits: BookCreditsView;
  try {
    [cover, credits] = await Promise.all([getCover({ db, actor }, bookId), getBookCredits({ db, actor }, bookId)]);
  } catch (error) {
    if (error instanceof AccessDeniedError) notFound();
    throw error;
  }

  return (
    <div className="min-h-screen bg-paper-kid">
      <main className="mx-auto flex max-w-6xl flex-col gap-4 p-6 font-body text-ink">
        <Link
          href={`/books/${encodeURIComponent(bookId)}/plan`}
          className="inline-flex min-h-12 w-fit items-center rounded-[14px] bg-white px-4 text-[16px] font-bold text-ink focus-visible:outline-3 focus-visible:outline-ink"
        >
          Back to my story
        </Link>
        <CoverDesigner
          bookId={bookId}
          bookTitle={cover.bookTitle}
          initial={{ title: cover.title, backBlurb: cover.backBlurb ?? "", dedication: cover.dedication ?? "" }}
          limits={{ title: maxCoverTitleLength, backBlurb: maxBackBlurbLength, dedication: maxDedicationLength }}
          pageLayouts={cover.pageLayouts}
          originalArtCount={cover.originalArtCount}
          save={saveCoverTextAction}
          initialThemeId={cover.themeId}
          saveTheme={saveCoverThemeAction}
          credits={credits.line}
          // Only the family's parent reassigns pages (SS-88).
          peopleHref={actor.kind === "parent" ? `/books/${encodeURIComponent(bookId)}/people` : undefined}
        />
      </main>
    </div>
  );
}
