import type { BookView, ChildProfileView, FamilyBook, listFamilyTurns } from "@storybook-studio/db/access";
import Link from "next/link";
import { turnSentence } from "@/components/editor/TurnPanel";
import { LocalTime } from "@/components/ui/LocalTime";
import { TextLink } from "@/components/ui/TextLink";
import { bookName } from "@/lib/books/name";
import { BookCover } from "./BookCover";

export type FamilyTurn = Awaited<ReturnType<typeof listFamilyTurns>>[number];

/** Where the bookshelf opens a book (SS-229): finished ones to read, one to approve at its checks, the rest where the work is. */
export function parentBookHref({ id, status, hasPages }: Pick<FamilyBook, "id" | "status" | "hasPages">): string {
  const base = `/books/${encodeURIComponent(id)}`;
  if (status === "approved" || status === "printed") return `${base}/read`;
  if (status === "review") return `${base}/preview`;
  return hasPages ? `${base}/pages/1` : `${base}/plan`;
}

/** "Your turn", "Pip’s turn" or "Another grown-up’s turn" (SS-89). */
export function turnOwner(turn: FamilyTurn, children: readonly ChildProfileView[]): string {
  if (turn.isMine) return "Your turn";
  if (turn.next.kind !== "child") return "Another grown-up’s turn";
  const id = turn.next.childProfileId;
  return `${children.find((c) => c.id === id)?.nickname ?? "A child"}’s turn`;
}

const statuses: Readonly<Record<BookView["status"], { readonly label: string; readonly className: string }>> = {
  draft: { label: "Draft", className: "bg-line" },
  review: { label: "Needs your approval", className: "bg-warning-soft" },
  approved: { label: "Approved", className: "bg-teal-soft" },
  printed: { label: "Printed", className: "bg-teal-soft" },
};

interface Props {
  readonly book: FamilyBook;
  readonly turn?: FamilyTurn;
  /** Whose turn it is, from `turnOwner`. */
  readonly owner: string | null;
  /** Whether share links are open for the family (SS-103); the share page is a 404 while they aren't. */
  readonly canShare: boolean;
}

/** One book on the family bookshelf (SS-216): its cover, status, whose turn it is, and what the parent can do. */
export function BookCard({ book, turn, owner, canShare }: Props) {
  const base = `/books/${encodeURIComponent(book.id)}`;
  const status = statuses[book.status];
  const finished = book.status === "approved" || book.status === "printed";
  return (
    <li className="group flex min-w-0 flex-col gap-2.5">
      <Link
        href={parentBookHref(book)}
        className="block cursor-pointer rounded-l-sm rounded-r-card focus-visible:outline-3 focus-visible:outline-offset-4 focus-visible:outline-focus"
      >
        <BookCover bookId={book.id} title={bookName(book)} />
      </Link>
      <span className={`self-start rounded-full px-2.5 py-0.5 text-sm font-strong ${status.className}`}>{status.label}</span>
      {turn && owner ? (
        <p data-testid="book-turn" className="text-sm">
          {owner}: {turnSentence(turn, "theirs")}
        </p>
      ) : null}
      <p className="text-sm text-ink-muted">
        Edited <LocalTime iso={book.lastEditedAt.toISOString()} />
      </p>
      <div className="flex flex-wrap gap-x-4 gap-y-1">
        {/* The web flipbook viewer (SS-102): approved books only. */}
        {finished ? <TextLink href={`${base}/read`}>Read it</TextLink> : null}
        {finished && canShare ? <TextLink href={`${base}/share`}>Share it</TextLink> : null}
        {book.status === "review" ? <TextLink href={`${base}/preview`}>Review it</TextLink> : null}
        {book.mode === "parent" ? <TextLink href={`${base}/plan`}>Plan it</TextLink> : null}
        <TextLink href={`${base}/people`}>Who’s making it</TextLink>
        {/* Asks first, behind the grown-up PIN (SS-230). */}
        <TextLink href={`${base}/delete`} aria-label={`Delete ${bookName(book)}`}>
          Delete
        </TextLink>
      </div>
    </li>
  );
}
