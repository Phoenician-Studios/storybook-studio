import { and, eq, isNull, sql } from "drizzle-orm";
import { z } from "zod";
import { auditLog, book, moderationFields, moderationFlag, page } from "../schema";
import { authorize } from "./authorize";
import type { AccessContext } from "./context";
import { InvalidInputError } from "./errors";
import { loadBookResource } from "./loaders";
import { parentKeepRefusal, type HoldState, type ParentKeepRefusal } from "./reviewRules";
import { flagFieldRevision } from "./storyText";

// Keeping a personal-information flag for a private print (SS-173, user
// decision 2026-12-14, interim, pending attorney review).
//
// On the Preview screen the parent can choose "Keep it" on a personal-info
// notice, behind the grown-up PIN. That lets the flag through the private-print
// release only (`book.approve`, the copy shipped to the family). The flag
// stays open: share links, the gallery and any public copy still need masking
// or a reviewer (SS-111 item 6), and staff still see it in the queue.
//
// - Who may keep which flag: `parentKeepRefusal` in reviewRules.ts, the same
//   module as the reviewer rules. Personal information on stored story text
//   only; never a child-safety, escalated or reviewer-decided flag, and never
//   while a staff review hold is on the book.
// - The keep is tied to the field's revision the parent saw. New or edited
//   words in that field lapse it (storyText.ts), so the flag counts again.
// - The keep and its audit row (parent, flag, category, field, time; no text)
//   land in one batch.

const opaqueId = z.string().min(1).max(64);
const keepSchema = z
  .object({
    bookId: opaqueId,
    field: z.enum(moderationFields),
    pageId: opaqueId.nullable(),
    revision: z.number().int().nonnegative(),
  })
  .strict();

export interface KeepForPrivatePrintInput {
  readonly bookId: string;
  /** The story-text field of the notice, as the release check lists it. */
  readonly field: (typeof moderationFields)[number];
  /** The page, for page text (and suggestions); null for book-level fields. */
  readonly pageId: string | null;
  /** The field revision the parent saw (the release check's `revision`). */
  readonly revision: number;
}

/** Why a keep was refused. Safe to show the parent in plain words; never says more about the flag. */
export class KeepNotAllowedError extends Error {
  override readonly name = "KeepNotAllowedError";
  constructor(readonly reason: ParentKeepRefusal | "no_flag" | "content_changed") {
    super("Keep not allowed");
  }
}

export interface KeepOutcome {
  readonly kept: true;
}

/**
 * Keep the open personal-information flag on one story-text field for a
 * private print (`storyText.keepForPrivatePrint`: the family's parent, with
 * the grown-up PIN). Refused with `KeepNotAllowedError` when the field has no
 * such flag, the rule refuses it, or the words changed since `revision`.
 */
export async function keepForPrivatePrint(ctx: AccessContext, input: KeepForPrivatePrintInput, now: Date = new Date()): Promise<KeepOutcome> {
  const parsed = keepSchema.safeParse(input);
  if (!parsed.success) throw new InvalidInputError(String(parsed.error.issues[0]?.path[0] ?? "input"));
  const { bookId, field, pageId, revision } = parsed.data;
  // Page text and suggestions name their page; the book-level fields name none.
  // (A suggestion is never kept: the rule refuses it, as its words aren't stored.)
  if ((field === "page_text" || field === "suggestion") !== (pageId !== null)) throw new InvalidInputError("pageId");

  const resource = await loadBookResource(ctx.db, bookId);
  // A page from another book is treated as a missing book, so IDs can't be probed.
  const [pageRow] =
    resource === null || pageId === null ? [] : await ctx.db.select({ id: page.id }).from(page).where(and(eq(page.id, pageId), eq(page.bookId, bookId)));
  const target = pageId !== null && pageRow === undefined ? null : resource;
  await authorize(ctx, "storyText.keepForPrivatePrint", target, { type: "book", id: bookId });
  if (target === null) throw new Error("authorize() lets a missing book through");
  if (ctx.actor.kind !== "parent") throw new Error("authorize() lets a non-parent keep a flag");
  const parentUserId = ctx.actor.parentUserId;
  const familyId = target.family.familyId;

  const sameField = and(
    eq(moderationFlag.source, "text_filter"),
    eq(moderationFlag.bookId, bookId),
    pageId === null ? isNull(moderationFlag.pageId) : eq(moderationFlag.pageId, pageId),
    eq(moderationFlag.field, field),
    eq(moderationFlag.category, "personal_info"),
    eq(moderationFlag.status, "open"),
  );
  const [[flag], [held]] = await ctx.db.batch([
    ctx.db
      .select({
        id: moderationFlag.id,
        source: moderationFlag.source,
        category: moderationFlag.category,
        field: moderationFlag.field,
        decision: moderationFlag.decision,
        escalatedBy: moderationFlag.escalatedBy,
        current: flagFieldRevision,
      })
      .from(moderationFlag)
      .where(sameField),
    ctx.db.select({ hold: book.reviewHold, heldBy: book.reviewHoldBy, twoReviewers: book.reviewHoldTwoReviewers }).from(book).where(eq(book.id, bookId)),
  ]);
  if (flag === undefined) throw new KeepNotAllowedError("no_flag");
  const hold: HoldState | null = held?.hold ? { hold: held.hold, heldBy: held.heldBy, twoReviewers: held.twoReviewers } : null;
  const refused = parentKeepRefusal(flag, hold);
  if (refused !== null) throw new KeepNotAllowedError(refused);
  if (flag.current !== revision) throw new KeepNotAllowedError("content_changed");

  const at = now.getTime();
  const auditId = crypto.randomUUID();
  const metadata = { bookId, category: flag.category, field, pageId, revision };
  const [updated] = await ctx.db.batch([
    ctx.db
      .update(moderationFlag)
      .set({ keptForPrintBy: parentUserId, keptForPrintAt: now, keptForPrintRevision: revision })
      .where(
        and(
          eq(moderationFlag.id, flag.id),
          eq(moderationFlag.status, "open"),
          // The rule re-checked in the write, so a reviewer's decision or a
          // hold that lands in between still wins.
          isNull(moderationFlag.decision),
          isNull(moderationFlag.escalatedBy),
          sql`${flagFieldRevision} = ${revision}`,
          sql`NOT EXISTS (SELECT 1 FROM book kb WHERE kb.id = ${bookId} AND kb.review_hold IS NOT NULL)`,
        ),
      )
      .returning({ id: moderationFlag.id }),
    // Straight after the update: written only if it changed the row. IDs,
    // codes and times only, never the text. Filed under the family, which
    // may read its own parent's actions (auditLog.read).
    // insert().select() lists every column in schema order (schema/safety.ts).
    ctx.db.insert(auditLog).select(sql`
      SELECT ${auditId}, ${at}, ${familyId}, 'parent', ${parentUserId}, 'storyText.keepForPrivatePrint',
        'moderation_flag', ${flag.id}, ${JSON.stringify(metadata)}
      WHERE changes() > 0`),
  ]);
  if (updated.length === 0) {
    const [[still], [heldNow]] = await ctx.db.batch([
      ctx.db.select({ decision: moderationFlag.decision, escalatedBy: moderationFlag.escalatedBy, status: moderationFlag.status }).from(moderationFlag).where(eq(moderationFlag.id, flag.id)),
      ctx.db.select({ hold: book.reviewHold }).from(book).where(eq(book.id, bookId)),
    ]);
    if (still === undefined || still.status !== "open") throw new KeepNotAllowedError("no_flag");
    if (still.decision !== null || still.escalatedBy !== null) throw new KeepNotAllowedError("staff_review");
    if (heldNow?.hold) throw new KeepNotAllowedError("review_hold");
    throw new KeepNotAllowedError("content_changed");
  }
  return { kept: true };
}
