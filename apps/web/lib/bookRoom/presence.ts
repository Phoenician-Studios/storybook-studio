import type { BookRoomState } from "@storybook-studio/book-room/client";

// Who else is in the book, and where (SS-122): the book room sends person IDs
// and the page each person has open (docs/live-editing.md); the editor puts
// them into words with the names the family already sees (`listBookPeople`).
// Nothing here is stored.

/** A name for someone the room may show, as `listBookPeople` gives it. */
export interface PresenceName {
  readonly kind: "parent" | "child";
  readonly id: string;
  readonly name: string;
  /** A child's preset avatar key; null for a grown-up. */
  readonly avatar: string | null;
}

export type PresenceWhere =
  | { readonly kind: "this_page" }
  | { readonly kind: "page"; readonly number: number }
  /** In the book with no page open, or on a page added since this one loaded. */
  | { readonly kind: "book" };

export interface PresenceLine {
  readonly key: string;
  readonly kind: "parent" | "child";
  readonly name: string;
  readonly avatar: string | null;
  readonly where: PresenceWhere;
}

/** Shown for someone the page has no name for (for example, someone added to the book since it loaded). */
export const unknownPersonName = "Someone";

const keyOf = (person: { readonly kind: string; readonly id: string }) => `${person.kind}:${person.id}`;

/**
 * Everyone in the room apart from the person looking, once each, in the
 * room's order. `pageNumbers` maps the book's page IDs to their numbers (1-based).
 */
export function presenceLines(
  state: Pick<BookRoomState, "people" | "you">,
  names: readonly PresenceName[],
  pageNumbers: Readonly<Record<string, number>>,
  currentPageId: string,
): PresenceLine[] {
  const byKey = new Map(names.map((n) => [keyOf(n), n]));
  const me = state.you === null ? null : keyOf(state.you);
  const lines: PresenceLine[] = [];
  const seen = new Set<string>();
  for (const { person, pageId } of state.people) {
    const key = keyOf(person);
    if (key === me || seen.has(key)) continue;
    seen.add(key);
    const known = byKey.get(key);
    const number = pageId === null ? undefined : pageNumbers[pageId];
    const where: PresenceWhere = pageId === currentPageId ? { kind: "this_page" } : number !== undefined ? { kind: "page", number } : { kind: "book" };
    lines.push({ key, kind: person.kind, name: known?.name ?? unknownPersonName, avatar: known?.avatar ?? null, where });
  }
  return lines;
}

/** "Kid A is on page 4", "Kid A is on this page too", "Kid A is in the book". */
export function presenceSentence(line: Pick<PresenceLine, "name" | "where">): string {
  switch (line.where.kind) {
    case "this_page":
      return `${line.name} is on this page too`;
    case "page":
      return `${line.name} is on page ${line.where.number}`;
    case "book":
      return `${line.name} is in the book`;
  }
}
