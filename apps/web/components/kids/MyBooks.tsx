import type { BookView, MyChildBook } from "@storybook-studio/db/access";
import Link from "next/link";
import { coverClassFor } from "@/components/parent/BookCover";
import { answerLabel } from "@/lib/planner/junior-cards";

const words: Readonly<Record<BookView["status"], string>> = {
  draft: "Keep making it",
  review: "A grown-up is looking at it",
  approved: "Read it",
  printed: "Read it",
};

/** Where a child opens a book: finished ones to read, the rest where they left off. */
export function kidBookHref(book: Pick<BookView, "id" | "status" | "mode">): string {
  const base = `/books/${encodeURIComponent(book.id)}`;
  if (book.status === "approved" || book.status === "printed") return `${base}/read`;
  // On a grown-up's book the plan is the grown-up's (SS-69), so the child sees the pages.
  return book.status === "review" || book.mode === "parent" ? `${base}/flipbook` : `${base}/plan`;
}

/** The book's title; until it has one, its hero (SS-218), as the planner says it. */
export function kidBookName({ title, hero }: Pick<MyChildBook, "title" | "hero">): string {
  return title.trim() || answerLabel("hero", hero ?? undefined)?.trim() || "My story";
}

/** The child's own books on their home (SS-217): a coloured book, its title and what to do with it. */
export function MyBooks({ books }: { readonly books: readonly MyChildBook[] }) {
  if (books.length === 0) return null;
  return (
    <section aria-labelledby="my-books" className="flex w-full flex-col gap-3">
      <h2 id="my-books" className="font-story text-3xl font-semibold">
        My books
      </h2>
      <ul className="grid gap-3 sm:grid-cols-2">
        {books.map((book) => (
          <li key={book.id} className="min-w-0">
            <Link
              href={kidBookHref(book)}
              className="flex h-full min-h-[84px] items-center gap-4 rounded-[18px] border-2 border-sand bg-white p-3 text-lg transition-colors duration-150 hover:bg-teal-soft active:bg-teal-soft focus-visible:outline-4 focus-visible:outline-offset-3 focus-visible:outline-marigold motion-reduce:transition-none"
            >
              <span aria-hidden="true" className={`grid h-16 w-14 flex-none place-items-center rounded-l-sm rounded-r-xl ${coverClassFor(book.id)}`}>
                <svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M12 6c-2-1.5-5-2-8-1.5v13c3-.5 6 0 8 1.5 2-1.5 5-2 8-1.5v-13c-3-.5-6 0-8 1.5zM12 6v13" />
                </svg>
              </span>
              <span className="flex min-w-0 flex-col">
                <span className="line-clamp-2 font-bold wrap-anywhere">{kidBookName(book)}</span>
                <span>{words[book.status]}</span>
              </span>
            </Link>
          </li>
        ))}
      </ul>
    </section>
  );
}
