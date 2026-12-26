/**
 * The keepsake pages added to every book: "About the Author" and the
 * copyright and date page. Both are generated, never typed in. These are the
 * page contents; the preview and the print renderer lay them out.
 */

/** Matches `ageBands` in packages/db/src/schema/enums.ts. */
export type AgeBand = "5-8" | "9-12";

/**
 * A child author, as the About the Author page may show them: nickname and age
 * band only (CLAUDE.md: child profiles hold nothing else). The type has no room
 * for a surname, school, photo or exact age, so none can reach the page.
 */
export interface ChildAuthor {
  readonly kind: "child";
  readonly nickname: string;
  readonly ageBand: AgeBand;
}

/** A grown-up co-author, shown by the name the family chose for them (for example "Dad"). */
export interface GrownUpAuthor {
  readonly kind: "grown_up";
  readonly displayName: string;
}

export type Author = ChildAuthor | GrownUpAuthor;

export interface KeepsakePage {
  readonly kind: "about_the_author" | "copyright";
  readonly heading: string;
  /** Paragraphs, in order. Plain text: the renderer sets them in the theme's fonts. */
  readonly lines: readonly string[];
}

/**
 * The logo at the foot of the copyright page, like a publisher's mark
 * (SS-223): print, the parent's PDF and the flipbook all draw it this size, in
 * the safe area's bottom left. It gives way (shrinks) if the words need the
 * room, so it can never stop a book from printing.
 */
export const COPYRIGHT_LOGO = { widthIn: 2.2, heightIn: 0.5 } as const;

const ageWords: Readonly<Record<AgeBand, string>> = { "5-8": "5 to 8", "9-12": "9 to 12" };

/** "Mia", "Mia and Dad", "Mia, Leo and Dad". */
export function joinNames(names: readonly string[]): string {
  if (names.length <= 1) return names[0] ?? "";
  return `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;
}

function nameOf(author: Author): string {
  return author.kind === "child" ? author.nickname : author.displayName;
}

/** About the Author: who made the book, using only nicknames and age bands. */
export function aboutTheAuthorPage(authors: readonly Author[]): KeepsakePage {
  if (authors.length === 0) throw new Error("A book needs at least one author");
  const lines = authors.map((a) =>
    a.kind === "child"
      ? `${a.nickname} made this book at age ${ageWords[a.ageBand]}.`
      : `${a.displayName} helped make this book.`,
  );
  return { kind: "about_the_author", heading: authors.length > 1 ? "About the Authors" : "About the Author", lines };
}

/**
 * The copyright and date page. The family keeps ownership of the book and the
 * company takes no assignment (Legal Workplan §2.5), so the notice names the
 * authors. Draft wording: counsel reviews it with the ToS [ATTORNEY].
 */
export function copyrightPage(input: {
  readonly title: string;
  readonly authors: readonly Author[];
  /** When the book was finished (approved). The page shows its year and full date. */
  readonly finishedOn: Date;
  /** True when the book's AI log isn't empty: the page then says AI helpers were used. */
  readonly usedAiHelpers: boolean;
  /** True when the author kept words AI drafted (SS-240). */
  readonly wordsDraftedByAi: boolean;
  /** True when a page prints a picture AI made from its words (SS-237). Interim wording [ATTORNEY]. */
  readonly aiMadePictures: boolean;
}): KeepsakePage {
  if (input.authors.length === 0) throw new Error("A book needs at least one author");
  const names = joinNames(input.authors.map(nameOf));
  const year = input.finishedOn.getUTCFullYear();
  const date = input.finishedOn.toLocaleDateString("en-US", { year: "numeric", month: "long", day: "numeric", timeZone: "UTC" });
  const lines = [
    // A book without a title gets no blank line.
    ...(input.title.trim() ? [input.title] : []),
    `Text and pictures © ${year} ${names}.`,
    `Finished on ${date}.`,
    ...(input.usedAiHelpers ? ["Some pictures or words were polished with AI helpers."] : []),
    ...(input.wordsDraftedByAi ? ["Some words were drafted by AI."] : []),
    ...(input.aiMadePictures ? ["Some pictures were made by an AI helper from the words of the story."] : []),
    "Made with Storybook Studio.",
  ];
  return { kind: "copyright", heading: "Copyright", lines };
}
