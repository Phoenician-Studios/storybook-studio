import type { BookView, ChildProfileView, listFamilyTurns } from "@storybook-studio/db/access";
import { turnSentence } from "@/components/editor/TurnPanel";
import { LocalTime } from "@/components/ui/LocalTime";
import { TextLink } from "@/components/ui/TextLink";
import { BookCover } from "./BookCover";

export type FamilyTurn = Awaited<ReturnType<typeof listFamilyTurns>>[number];

export const bookTitle = (title: string) => title.trim() || "Untitled story";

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
  readonly book: BookView;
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
      <BookCover bookId={book.id} title={bookTitle(book.title)} />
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
      </div>
    </li>
  );
}
