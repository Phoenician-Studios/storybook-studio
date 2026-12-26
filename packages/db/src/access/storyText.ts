import type { BookResource } from "@storybook-studio/policy";
import { atLeast, scanText, type ModerationSeverity, type TextModerationCategory } from "@storybook-studio/text-scan";
import { and, eq, inArray, isNotNull, isNull, notInArray, sql, type SQL } from "drizzle-orm";
import { z } from "zod";
import { book, moderationFields, moderationFlag, page } from "../schema";
import { authorize } from "./authorize";
import { versionIsCurrent } from "./currentVersion";
import type { AccessContext } from "./context";
import type { Database } from "./db";
import { InvalidInputError } from "./errors";
import { loadBookResource } from "./loaders";
import { parentKeepableCategories } from "./reviewRules";

// Story-text filters (SS-106): the local text checks from SS-159
// (@storybook-studio/text-scan: personal information and the maintained word
// list, no vendor) run on the book's own text whenever it is saved, and again
// in the release gate before print or publish (releaseGate.ts).
//
// - The child's text is never changed, masked or refused because of a
//   finding. Saving always goes ahead; the writer is only told when the text
//   holds personal information, so the editor can show a gentle prompt.
// - A finding becomes a `moderation_flag` row (source `text_filter`): IDs,
//   category, field and time. Never the text or the words that matched. The
//   text is scanned in memory and stored nowhere new; nothing here logs it.
// - A flagged book needs review before print and publish (releaseGate.ts).
//   The admin review queue (SS-110) resolves flags.
// - Retention: the `moderation_flags` row in packages/policy retention.ts
//   (12 months after resolution, SS-115). Flags go with their page, book and
//   family by foreign-key cascade.

export type StoryTextField = (typeof moderationFields)[number];

/**
 * The lowest severity that flags a child's own words. AI output is held to
 * "low" (SS-159); a child's story is held to "medium", so everyday words in
 * the word list's low tier ("stupid", "hell", "i love you") don't hold a
 * book for review. Personal information is always "high", so it always
 * flags. Interim, pending attorney review.
 */
export const storyTextFlagThreshold: ModerationSeverity = "medium";

/**
 * Categories a later clean save of the same field clears by itself: once the
 * text no longer holds them there is nothing left to review. Only profanity.
 * Everything else stays open for a person to review even after the words are
 * removed: abuse, grooming, self-harm and sexual content (interim legal
 * positions, SS-109), and personal information, which only a reviewer clears
 * (SS-110: a parent can't clear a personal-info flag by editing the text, so
 * a reviewer checks the book before it is printed or shared; open product
 * decision, interim, pending attorney review).
 */
const selfClearingCategories: readonly TextModerationCategory[] = ["profanity"];

/** Marks a flag cleared by a clean re-scan rather than by a reviewer. */
export const rescanResolver = "system:text_rescan";

/** What a save tells the writer. Only personal information is ever surfaced (see StoryTextCheck). */
export interface StoryTextCheck {
  /**
   * True when the saved text holds personal information (an address, phone
   * number, email, full name, school...). The editor shows the gentle prompt.
   * Other findings are flagged silently: a pop-up triggered by what the child
   * wrote could tip off an abuser (interim legal positions, SS-109).
   */
  readonly personalInfo: boolean;
}

export const cleanCheck: StoryTextCheck = { personalInfo: false };

/** The categories in `text` at or above the story-text threshold. Empty text has none. */
export function scanStoryText(text: string): ReadonlySet<TextModerationCategory> {
  const found = new Set<TextModerationCategory>();
  if (text.trim().length === 0) return found;
  // scanText refuses text over its limit (RangeError); every field here is
  // limited far below it, so a throw means a bug and propagates (fails closed).
  for (const finding of scanText(text).findings) {
    if (atLeast(finding.severity, storyTextFlagThreshold)) found.add(finding.category);
  }
  return found;
}

export function checkFor(found: ReadonlySet<TextModerationCategory>): StoryTextCheck {
  return { personalInfo: found.has("personal_info") };
}

/** Where a piece of story text lives. `pageId` is set for page text and suggestions, else null. */
export interface StoryTextTarget {
  readonly familyId: string;
  readonly bookId: string;
  readonly pageId: string | null;
  readonly field: StoryTextField;
}

function sameField(target: StoryTextTarget): SQL {
  return and(
    eq(moderationFlag.source, "text_filter"),
    eq(moderationFlag.bookId, target.bookId),
    target.pageId === null ? isNull(moderationFlag.pageId) : eq(moderationFlag.pageId, target.pageId),
    eq(moderationFlag.field, target.field),
  ) as SQL;
}

function sameTarget(target: StoryTextTarget): SQL {
  return and(sameField(target), eq(moderationFlag.status, "open")) as SQL;
}

/**
 * What a scan was made from, so its statements only apply while that is
 * still what the book holds.
 *
 * - `stored`: text as stored in the book: just written by this batch (a
 *   save) or read earlier (the release gate's re-scan). Each statement
 *   re-checks in SQL that the stored text is still exactly `text`; if a save
 *   changed it in between, the statement does nothing (that save scanned and
 *   flagged its own text in its own batch, so nothing goes unchecked). A
 *   reviewer's decision (resolved or dismissed by someone other than the
 *   re-scan) made after the field's text last changed is kept: the same
 *   words aren't flagged again. Each field has its own text timestamp, set
 *   only when its value changes (see the save paths), so new words, and only
 *   new words in that field, get a new check.
 * - `unstored`: text that isn't stored here (a suggestion before its feature
 *   saves it). Every finding flags.
 */
export type ScanBasis = { readonly kind: "stored"; readonly text: string } | { readonly kind: "unstored" };

/** True while the field's stored text is still `text`. */
function textStillIs(target: StoryTextTarget, text: string): SQL {
  switch (target.field) {
    case "page_text":
      return sql`EXISTS (SELECT 1 FROM page WHERE id = ${target.pageId} AND book_id = ${target.bookId} AND text = ${text})`;
    case "book_title":
      return sql`EXISTS (SELECT 1 FROM book WHERE id = ${target.bookId} AND title = ${text})`;
    case "cover_title":
      return sql`EXISTS (SELECT 1 FROM cover WHERE book_id = ${target.bookId} AND title = ${text})`;
    case "back_blurb":
      return sql`EXISTS (SELECT 1 FROM cover WHERE book_id = ${target.bookId} AND coalesce(back_blurb, '') = ${text})`;
    case "dedication":
      return sql`EXISTS (SELECT 1 FROM cover WHERE book_id = ${target.bookId} AND coalesce(dedication, '') = ${text})`;
    case "suggestion":
      return sql`1`;
  }
}

/** When the field's text last changed (ms), for comparing with a reviewer's decision. */
function fieldChangedAt(target: StoryTextTarget): SQL {
  switch (target.field) {
    case "page_text":
      return sql`(SELECT coalesce(text_updated_at, 0) FROM page WHERE id = ${target.pageId})`;
    case "book_title":
      return sql`(SELECT coalesce(title_updated_at, 0) FROM book WHERE id = ${target.bookId})`;
    case "cover_title":
      return sql`(SELECT coalesce(title_updated_at, 0) FROM cover WHERE book_id = ${target.bookId})`;
    case "back_blurb":
      return sql`(SELECT coalesce(back_blurb_updated_at, 0) FROM cover WHERE book_id = ${target.bookId})`;
    case "dedication":
      return sql`(SELECT coalesce(dedication_updated_at, 0) FROM cover WHERE book_id = ${target.bookId})`;
    case "suggestion":
      // Not stored, so there's no revision to tie a decision to: never kept.
      return sql`NULL`;
  }
}

/** A reviewer decided this field and category after the field last changed. */
function reviewedSinceChange(target: StoryTextTarget, category: TextModerationCategory): SQL {
  return sql`EXISTS (
    SELECT 1 FROM moderation_flag WHERE ${and(sameField(target), eq(moderationFlag.category, category))}
      AND status IN ('resolved', 'dismissed')
      AND (resolved_by IS NULL OR resolved_by <> ${rescanResolver})
      AND resolved_at > ${fieldChangedAt(target)}
  )`;
}

/**
 * The statements that bring a field's text-filter flags in line with a scan:
 * one open flag per category found (an existing open one is kept, so saving
 * again doesn't pile up rows), and self-clearing categories that are no
 * longer found are resolved. An open flag on the field also sends an
 * approved book back to `review`, so a print order can't use an approval
 * given before the flag.
 * Put them in the same batch as the save.
 * Authorize `storyText.flag` on the book first. Internal.
 */
export function flagStatements(
  db: Database,
  target: StoryTextTarget,
  found: ReadonlySet<TextModerationCategory>,
  now: Date,
  basis: ScanBasis,
) {
  const at = now.getTime();
  const current = basis.kind === "stored" ? textStillIs(target, basis.text) : sql`1`;
  const statements = [...found].map((category) => {
    const keepReview = basis.kind === "stored" ? sql`AND NOT ${reviewedSinceChange(target, category)}` : sql``;
    // insert().select() lists every column in schema order (schema/safety.ts).
    return db.insert(moderationFlag).select(sql`
      SELECT ${crypto.randomUUID()}, ${target.familyId}, ${target.bookId}, ${target.pageId}, NULL,
        'text_filter', ${category}, NULL, ${target.field}, 'open', NULL, ${at}, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL
      WHERE NOT EXISTS (
        SELECT 1 FROM moderation_flag WHERE ${and(sameTarget(target), eq(moderationFlag.category, category))}
      ) AND ${current} ${keepReview}`);
  });
  // A parent's keep for a private print (SS-173) holds only for the words
  // they kept: once the field's words change, the keep lapses and the flag
  // counts again everywhere (re-raised). Runs after the save in the batch, so
  // it sees the field's new revision.
  const lapse =
    basis.kind === "stored"
      ? [
          db
            .update(moderationFlag)
            .set({ keptForPrintBy: null, keptForPrintAt: null, keptForPrintRevision: null })
            .where(
              and(
                sameTarget(target),
                isNotNull(moderationFlag.keptForPrintRevision),
                sql`${moderationFlag.keptForPrintRevision} IS NOT ${fieldChangedAt(target)}`,
              ),
            ),
        ]
      : [];
  const cleared = selfClearingCategories.filter((c) => !found.has(c));
  const resolve =
    cleared.length === 0
      ? []
      : [
          db
            .update(moderationFlag)
            .set({ status: "resolved", resolvedBy: rescanResolver, resolvedAt: now })
            .where(and(sameTarget(target), inArray(moderationFlag.category, cleared), current)),
        ];
  // An open flag on the field after this batch, that a parent's keep doesn't
  // cover, sends an approved book back to `review`, so a print order can't
  // use an approval given before it. On stored text this also covers a keep
  // that lapsed with clean words (Codex, PR #53): personal information never
  // clears itself, so the flag holds the book again. A finding a reviewer
  // already decided isn't open, so it doesn't undo an approval. A flag the
  // parent kept for a private print doesn't either (SS-173): "approved" is
  // the private-print approval, and public releases re-check flags themselves.
  const unapprove =
    found.size === 0 && basis.kind !== "stored"
      ? []
      : [
          db
            .update(book)
            .set({ status: "review" })
            .where(
              and(
                eq(book.id, target.bookId),
                eq(book.status, "approved"),
                current,
                sql`EXISTS (SELECT 1 FROM moderation_flag WHERE ${and(
                  sameTarget(target),
                  basis.kind === "stored" ? undefined : inArray(moderationFlag.category, [...found]),
                )} AND NOT ${keptForPrivatePrint})`,
              ),
            ),
        ];
  return [...statements, ...lapse, ...resolve, ...unapprove];
}

/**
 * Authorize `storyText.flag` on the book, for the same actor that is saving.
 * The save's own action (page.update, book.update) is authorized first; this
 * checks the actor may also record the flags, so the save and its flags land
 * together or not at all.
 */
export async function authorizeFlagging(ctx: AccessContext, book: BookResource | null, bookId: string): Promise<void> {
  await authorize(ctx, "storyText.flag", book, { type: "book", id: bookId });
}

const opaqueId = z.string().min(1).max(64);
const maxSuggestionLength = 2000;

const suggestionSchema = z
  .object({
    bookId: opaqueId,
    pageId: opaqueId,
    text: z.string().max(maxSuggestionLength),
  })
  .strict();

export interface SuggestionText {
  readonly bookId: string;
  readonly pageId: string;
  readonly text: string;
}

/**
 * Screen a suggestion an adult leaves on a page (product plan §4) before it
 * is saved, and record any flags against the page (field `suggestion`).
 * `createSuggestion` (SS-90) runs the same screen inline, since it must know
 * whether anything was found (not only personal information) before storing. Authorized as `storyText.flag` on the
 * book; the page must belong to the book.
 */
export async function screenSuggestionText(ctx: AccessContext, input: SuggestionText): Promise<StoryTextCheck> {
  const parsed = suggestionSchema.safeParse(input);
  if (!parsed.success) throw new InvalidInputError(String(parsed.error.issues[0]?.path[0] ?? "input"));
  const { bookId, pageId, text } = parsed.data;

  const book = await loadBookResource(ctx.db, bookId);
  // A page from another book is treated as a missing book, so IDs can't be probed.
  const [row] = book === null ? [] : await ctx.db.select({ id: page.id }).from(page).where(and(eq(page.id, pageId), eq(page.bookId, bookId)));
  await authorizeFlagging(ctx, row === undefined ? null : book, bookId);
  if (book === null) throw new Error("authorize() lets a missing book through");

  const found = scanStoryText(text);
  const statements = flagStatements(ctx.db, { familyId: book.family.familyId, bookId, pageId, field: "suggestion" }, found, new Date(), {
    kind: "unstored",
  });
  const [first, ...rest] = statements;
  if (first !== undefined) await ctx.db.batch([first, ...rest]);
  return checkFor(found);
}

/** Open flags of any source except AI output on the book, its pages or its assets. Internal. */
export function openBookFlagsWhere(bookId: string | SQL): SQL {
  return and(
    eq(moderationFlag.status, "open"),
    // A flag on AI output names an output that was dropped and never reached
    // the book (SS-159), so it doesn't hold the book's release.
    notInArray(moderationFlag.source, ["ai_output"]),
    // A flag on an image (SS-107) holds the book only while the book shows
    // that image (a page's drawing, the front cover's picture or a chosen AI
    // version). A redrawn page's old drawing can stay in the page history,
    // still blocked and still in the staff queue, without holding the
    // corrected book (Codex, PR #87). Putting it back (a restore) shows it
    // again, and then this flag and the hidden picture hold the book again.
    sql`NOT (${moderationFlag.source} = 'image_moderation' AND ${moderationFlag.assetId} IS NOT NULL AND NOT (
      ${moderationFlag.assetId} IN (SELECT drawing_asset_id FROM page WHERE book_id = ${bookId} AND drawing_asset_id IS NOT NULL)
      OR ${moderationFlag.assetId} IN (SELECT front_image_asset_id FROM cover WHERE book_id = ${bookId} AND front_image_asset_id IS NOT NULL)
      OR ${moderationFlag.assetId} IN (SELECT v.asset_id FROM ai_version v JOIN page p ON p.id = v.page_id
        WHERE p.book_id = ${bookId} AND v.chosen_at IS NOT NULL AND ${versionIsCurrent("v", "p")})))`,
    sql`(${moderationFlag.bookId} = ${bookId}
      OR ${moderationFlag.pageId} IN (SELECT id FROM page WHERE book_id = ${bookId})
      OR ${moderationFlag.assetId} IN (SELECT id FROM asset WHERE book_id = ${bookId}))`,
  ) as SQL;
}

/**
 * The current revision of a flag's own field (its text timestamp in ms, 0 if
 * never changed), or NULL for a field that isn't stored (a suggestion) or a
 * flag on no field. For SQL on `moderation_flag` rows. Internal.
 */
export const flagFieldRevision = sql<number | null>`CASE ${moderationFlag.field}
  WHEN 'page_text' THEN (SELECT coalesce(text_updated_at, 0) FROM page rp WHERE rp.id = ${moderationFlag.pageId})
  WHEN 'book_title' THEN (SELECT coalesce(title_updated_at, 0) FROM book rb WHERE rb.id = ${moderationFlag.bookId})
  WHEN 'cover_title' THEN (SELECT coalesce(title_updated_at, 0) FROM cover rc WHERE rc.book_id = ${moderationFlag.bookId})
  WHEN 'back_blurb' THEN (SELECT coalesce(back_blurb_updated_at, 0) FROM cover rc WHERE rc.book_id = ${moderationFlag.bookId})
  WHEN 'dedication' THEN (SELECT coalesce(dedication_updated_at, 0) FROM cover rc WHERE rc.book_id = ${moderationFlag.bookId})
  ELSE NULL END`;

/**
 * True for a `moderation_flag` row whose parent keep still lets it through
 * for a private print (SS-173). The SQL form of `parentKeepCounts` in
 * reviewRules.ts (the table-driven test in staffReview.authz.test.ts checks
 * they agree), so it holds under concurrent writes. Internal.
 */
export const keptForPrivatePrint = sql`(
  ${moderationFlag.source} = 'text_filter'
  AND ${moderationFlag.category} IN ${sql.raw(`(${parentKeepableCategories.map((c) => `'${c}'`).join(", ")})`)}
  AND ${moderationFlag.field} IS NOT NULL AND ${moderationFlag.field} <> 'suggestion'
  AND ${moderationFlag.decision} IS NULL AND ${moderationFlag.escalatedBy} IS NULL
  AND ${moderationFlag.keptForPrintRevision} IS NOT NULL
  AND ${moderationFlag.keptForPrintRevision} = ${flagFieldRevision}
  AND NOT EXISTS (SELECT 1 FROM book hb WHERE hb.id = ${moderationFlag.bookId} AND hb.review_hold IS NOT NULL)
)`;
