import type { FamilyBook } from "@storybook-studio/db/access";
import { turnSentence } from "@/components/editor/TurnPanel";
import { Card } from "@/components/ui/Card";
import { TextLink } from "@/components/ui/TextLink";
import { bookName } from "@/lib/books/name";
import type { FamilyTurn } from "./BookCard";

/**
 * "Waiting on you" at the top of the bookshelf (SS-216): books a child sent for
 * approval, and turns that are the parent's. State, not a nudge: nothing shows
 * when nothing waits.
 */
export function WaitingOnYou({ books, turns }: { readonly books: readonly FamilyBook[]; readonly turns: readonly FamilyTurn[] }) {
  const bookOf = new Map(books.map((b) => [b.id, b]));
  const items = [
    ...books
      .filter((b) => b.status === "review")
      .map((b) => ({
        key: `review-${b.id}`,
        heading: "A book needs your approval",
        body: `“${bookName(b)}” is finished. Check it before it can be shared or printed.`,
        href: `/books/${encodeURIComponent(b.id)}/preview`,
        action: "Review and approve",
      })),
    ...turns
      .filter((t) => t.isMine)
      .map((t) => ({
        key: `turn-${t.bookId}`,
        heading: `It’s your turn on “${bookName(bookOf.get(t.bookId) ?? t)}”`,
        body: `Now you ${turnSentence(t, "mine")}.`,
        href: `/books/${encodeURIComponent(t.bookId)}/pages/${t.pageNumber ?? 1}`,
        action: `Open page ${t.pageNumber ?? 1}`,
      })),
  ];
  if (items.length === 0) return null;
  return (
    <section aria-labelledby="waiting-h" className="flex flex-col gap-3">
      <h2 id="waiting-h" className="text-[28px] leading-tight font-semibold">
        Waiting on you
      </h2>
      <p className="leading-relaxed text-ink-muted">Someone in your family would love your help with these.</p>
      <ul className="grid gap-4 md:grid-cols-2 lg:grid-cols-3">
        {items.map((item) => (
          <Card as="li" key={item.key} padding="md" gap={2} className="shadow-sm">
            <p className="font-strong">{item.heading}</p>
            <p className="leading-relaxed text-ink-muted">{item.body}</p>
            <TextLink href={item.href} className="self-start">
              {item.action}
            </TextLink>
          </Card>
        ))}
      </ul>
    </section>
  );
}
