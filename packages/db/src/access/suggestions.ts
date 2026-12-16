import { and, asc, eq, isNull } from "drizzle-orm";
import { z } from "zod";
import { page, parentUser, suggestion, suggestionKinds, suggestionStickers } from "../schema";
import { authorize } from "./authorize";
import { notOnLegalHold } from "./childDeletion";
import type { AccessContext } from "./context";
import { InvalidInputError } from "./errors";
import { loadPageResource } from "./loaders";
import { updatePageText } from "./pages";
import { flagStatements, scanStoryText } from "./storyText";

// Suggestions, not overwrites (SS-90, product plan §4): a grown-up leaves new
// words or a note on a page; the child whose page it is (or the family's
// parent) takes or dismisses it. Taking words saves them as the child's own
// edit through `updatePageText`, so the credit stays the child's (SS-88).
// Every suggestion is screened by the story-text filter (SS-106) before it is
// stored; a flagged one is never stored, so the child never sees it.

export type SuggestionKind = (typeof suggestionKinds)[number];
export type SuggestionSticker = (typeof suggestionStickers)[number];

const maxSuggestionLength = 2000;

const newSuggestion = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("words"), text: z.string().trim().min(1).max(maxSuggestionLength) }).strict(),
  z
    .object({ kind: z.literal("note"), text: z.string().trim().min(1).max(maxSuggestionLength), sticker: z.enum(suggestionStickers).nullable().optional() })
    .strict(),
]);

export type NewSuggestion = z.input<typeof newSuggestion>;

export interface SuggestionView {
  readonly id: string;
  readonly kind: SuggestionKind;
  readonly sticker: SuggestionSticker | null;
  readonly text: string;
  /** From one of the family's own grown-ups (else an invited co-author). Never who, by ID. */
  readonly fromFamily: boolean;
  readonly createdAt: Date;
}

/**
 * Leave a suggestion on a page (`suggestion.create`: the family's parents and
 * invited co-authors, with VPC). Screened first: when the filter finds
 * anything, the flags are recorded against the page (field `suggestion`) and
 * nothing is stored. The answer says whether it was stored, never why not.
 */
export async function createSuggestion(ctx: AccessContext, pageId: string, input: NewSuggestion): Promise<{ readonly stored: boolean }> {
  const resource = await loadPageResource(ctx.db, pageId);
  await authorize(ctx, "suggestion.create", resource, { type: "page", id: pageId });
  if (resource === null) throw new Error("authorize() lets a missing page through");
  if (ctx.actor.kind !== "parent") throw new Error("suggestion.create lets only grown-ups through");
  const parsed = newSuggestion.safeParse(input);
  if (!parsed.success) throw new InvalidInputError(String(parsed.error.issues[0]?.path[0] ?? "input"));
  const { familyId } = resource.book.family;
  const bookId = resource.book.bookId;

  const found = scanStoryText(parsed.data.text);
  if (found.size > 0) {
    const [first, ...rest] = flagStatements(ctx.db, { familyId, bookId, pageId, field: "suggestion" }, found, new Date(), { kind: "unstored" });
    if (first !== undefined) await ctx.db.batch([first, ...rest]);
    return { stored: false };
  }
  await ctx.db.insert(suggestion).values({
    id: crypto.randomUUID(),
    familyId,
    bookId,
    pageId,
    authorParentUserId: ctx.actor.parentUserId,
    kind: parsed.data.kind,
    sticker: parsed.data.kind === "note" ? (parsed.data.sticker ?? null) : null,
    text: parsed.data.text,
  });
  return { stored: true };
}

/** A page's open suggestions, oldest first (`suggestion.read`). */
export async function listSuggestions(ctx: AccessContext, pageId: string): Promise<SuggestionView[]> {
  const resource = await loadPageResource(ctx.db, pageId);
  await authorize(ctx, "suggestion.read", resource, { type: "page", id: pageId });
  if (resource === null) throw new Error("authorize() lets a missing page through");
  const rows = await ctx.db
    .select({
      id: suggestion.id,
      kind: suggestion.kind,
      sticker: suggestion.sticker,
      text: suggestion.text,
      authorFamilyId: parentUser.familyId,
      createdAt: suggestion.createdAt,
    })
    .from(suggestion)
    .innerJoin(parentUser, eq(parentUser.id, suggestion.authorParentUserId))
    .where(and(eq(suggestion.pageId, pageId), isNull(suggestion.decidedAt)))
    .orderBy(asc(suggestion.createdAt), asc(suggestion.id));
  const familyId = resource.book.family.familyId;
  return rows.map(({ authorFamilyId, ...r }) => ({ ...r, fromFamily: authorFamilyId === familyId }));
}

/**
 * Take or dismiss a suggestion (`suggestion.decide`: the child credited on
 * the page, or the family's parent). Taking words saves them through
 * `updatePageText` as the actor (`page.write`, scanned and credited as any
 * save); taking a note is the same as dismissing it. Then the suggestion is
 * deleted, or, while the family is on legal hold, marked decided and hidden.
 * A suggestion that's gone, or someone else's, is `not_found`. Returns the
 * words now on the page when new words were taken, else null.
 */
export async function decideSuggestion(ctx: AccessContext, suggestionId: string, decision: "take" | "dismiss"): Promise<{ readonly text: string | null }> {
  if (decision !== "take" && decision !== "dismiss") throw new InvalidInputError("decision");
  const [row] = await ctx.db
    .select({ id: suggestion.id, pageId: suggestion.pageId, familyId: suggestion.familyId, kind: suggestion.kind, text: suggestion.text })
    .from(suggestion)
    .innerJoin(page, eq(page.id, suggestion.pageId))
    .where(and(eq(suggestion.id, suggestionId), isNull(suggestion.decidedAt)));
  const resource = row === undefined ? null : await loadPageResource(ctx.db, row.pageId);
  await authorize(ctx, "suggestion.decide", resource, { type: "suggestion", id: suggestionId });
  if (row === undefined || resource === null) throw new Error("authorize() lets a missing suggestion through");
  const takes = decision === "take" && row.kind === "words";
  if (takes) await updatePageText(ctx, row.pageId, row.text);
  await ctx.db.batch([
    ctx.db.update(suggestion).set({ decidedAt: new Date() }).where(eq(suggestion.id, row.id)),
    ctx.db.delete(suggestion).where(and(eq(suggestion.id, row.id), notOnLegalHold(row.familyId))),
  ]);
  return { text: takes ? row.text : null };
}
