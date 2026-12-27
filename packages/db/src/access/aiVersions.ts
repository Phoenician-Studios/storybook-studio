import { layoutHasPicture } from "@storybook-studio/book-layout";
import { and, asc, eq, inArray, isNotNull, isNull, not, sql } from "drizzle-orm";
import { z } from "zod";
import { aiCreditFeatures, aiUseLog, aiVersion, aiVersionFeatures, aiVersionSlots, asset, book, page } from "../schema";
import { authorize } from "./authorize";
import type { AccessContext } from "./context";
import { draftUndone } from "./draftAccess";
import { isCurrentVersion, versionIsCurrent } from "./currentVersion";
import type { Database } from "./db";
import { InvalidInputError } from "./errors";
import { loadBookResource, loadPageResource } from "./loaders";
import type { MediaBucket } from "./media/context";
import { maxUploadBytes, uploadContentTypes } from "./media/issue";
import { newMediaKey } from "./media/keys";
import { displayableModerationStatuses } from "./media/moderation";
import { pageSnapshotStatements } from "./pageVersions";

// AI versions of a page's picture (SS-86; product plan §1 "The original is
// always kept", §3.3a "Default is always the original").
//
// - The child's original is the page's drawing (`page.drawing_asset_id`).
//   Nothing in this module ever changes it.
// - `saveAiVersion` stores a released Magic Polish output (SS-83) next to
//   the original. It is never chosen on save: AI versions are offered, never
//   pre-selected. It must come from a logged AI call on this page, made from
//   the page's current original, so every stored version is in the AI-use log.
//   The credit follows the picture shown (SS-172): a chosen version turns the
//   page's "polished with AI helpers" on, and "Keep my drawing" turns it off.
// - `chooseAiVersion` puts one in the book; `keepOriginalDrawing` is the
//   one-tap undo back to the original, open even with the AI helpers off.
// - The page shows an AI version only while it is chosen and was made from
//   the current original. Otherwise it shows the original.
//
// Retention (packages/policy retention.ts, `ai_versions`): chosen versions
// stay with the book; the nightly `ai-versions` rule deletes versions not
// chosen for `aiVersionUnchosenDays`, and any whose page or original is gone
// (src/access/retention/aiVersions.ts).

export type AiVersionSlot = (typeof aiVersionSlots)[number];
export type AiVersionFeature = (typeof aiVersionFeatures)[number];

/** The AI feature `saveAiVersion` stores in each slot. Page pictures (SS-237) are stored by their own job only. */
const featureForSlot: Readonly<Record<AiVersionSlot, AiVersionFeature>> = { drawing: "magic_polish" };

const opaqueId = z.string().min(1).max(64);

/** Where an AI version came from (from the AI client's `provenance`, SS-34). */
export interface AiVersionProvenance {
  readonly feature: AiVersionFeature;
  readonly provider: string;
  readonly model: string;
  readonly generatedAt: Date;
}

export interface AiVersionView {
  readonly id: string;
  readonly pageId: string;
  readonly slot: AiVersionSlot;
  /** The AI image. Read it through a signed URL (`issueAssetDownloadUrl`). */
  readonly assetId: string;
  /** The child's original it was made from. For a page picture (SS-237), the drawing the page had, or null for none. */
  readonly sourceAssetId: string | null;
  readonly provenance: AiVersionProvenance;
  /** True while this version is in the book in place of the original. */
  readonly chosen: boolean;
}

/** What a page slot shows: the child's original, or the AI version chosen for it. */
export type ShownPicture =
  | { readonly kind: "original"; readonly assetId: string | null }
  | { readonly kind: "ai_version"; readonly assetId: string; readonly version: AiVersionView };

export interface PageAiVersions {
  readonly pageId: string;
  readonly slot: AiVersionSlot;
  /** The child's original, always kept. Null while the page has no drawing yet. */
  readonly originalAssetId: string | null;
  /** The versions made from the current original, oldest first. */
  readonly versions: readonly AiVersionView[];
  readonly shown: ShownPicture;
}

const saveSchema = z
  .object({
    pageId: opaqueId,
    slot: z.enum(aiVersionSlots),
    sourceAssetId: opaqueId,
    provenance: z
      .object({
        feature: z.enum(aiVersionFeatures),
        provider: z.string().min(1).max(64).regex(/^[a-z0-9_-]+$/),
        model: z.string().min(1).max(128).regex(/^[A-Za-z0-9._:@/-]+$/),
        generatedAt: z.date().refine((d) => !Number.isNaN(d.getTime())),
      })
      .strict(),
    image: z
      .object({
        bytes: z.instanceof(ArrayBuffer).refine((b) => b.byteLength > 0 && b.byteLength <= maxUploadBytes),
        contentType: z.enum(uploadContentTypes),
      })
      .strict(),
  })
  .strict();

export interface NewAiVersion {
  readonly pageId: string;
  readonly slot: AiVersionSlot;
  /** The page's current original the AI worked from (the AI call's `childInput`). */
  readonly sourceAssetId: string;
  readonly provenance: AiVersionProvenance;
  readonly image: { readonly bytes: ArrayBuffer; readonly contentType: (typeof uploadContentTypes)[number] };
}

/** An AI version was refused: not from this page's original, or not from a logged AI call. Safe to show as "invalid input". */
function invalid(field: string): never {
  throw new InvalidInputError(field);
}

const versionColumns = {
  id: aiVersion.id,
  pageId: aiVersion.pageId,
  slot: aiVersion.slot,
  assetId: aiVersion.assetId,
  sourceAssetId: aiVersion.sourceAssetId,
  feature: aiVersion.feature,
  provider: aiVersion.provider,
  model: aiVersion.model,
  generatedAt: aiVersion.generatedAt,
  chosenAt: aiVersion.chosenAt,
};

type VersionRow = {
  id: string;
  pageId: string | null;
  slot: AiVersionSlot;
  assetId: string;
  sourceAssetId: string | null;
  feature: AiVersionFeature;
  provider: string;
  model: string;
  generatedAt: Date;
  chosenAt: Date | null;
};

function toView(row: VersionRow): AiVersionView | null {
  if (row.pageId === null) return null;
  return {
    id: row.id,
    pageId: row.pageId,
    slot: row.slot,
    assetId: row.assetId,
    sourceAssetId: row.sourceAssetId,
    provenance: { feature: row.feature, provider: row.provider, model: row.model, generatedAt: row.generatedAt },
    chosen: row.chosenAt !== null,
  };
}

/**
 * An AI version's image may be shown (SS-107): it passed image moderation.
 * A new version is `held` until it does, and a blocked one is hidden.
 */
const versionShowable = sql`EXISTS (SELECT 1 FROM asset a WHERE a.id = ${aiVersion.assetId} AND ${inArray(sql`a.moderation_status`, [...displayableModerationStatuses])})`;

/** Only versions that go with the page's current original count; anything else is never shown or chosen. */
function current(rows: readonly VersionRow[], originalAssetId: string | null): AiVersionView[] {
  return rows
    .filter((r) => isCurrentVersion(r, originalAssetId))
    .map(toView)
    .filter((v): v is AiVersionView => v !== null);
}

function shownFor(versions: readonly AiVersionView[], originalAssetId: string | null): ShownPicture {
  const chosen = versions.find((v) => v.chosen);
  return chosen ? { kind: "ai_version", assetId: chosen.assetId, version: chosen } : { kind: "original", assetId: originalAssetId };
}

async function pageOriginal(ctx: AccessContext, pageId: string): Promise<{ bookId: string; originalAssetId: string | null }> {
  const [row] = await ctx.db.select({ bookId: page.bookId, drawing: page.drawingAssetId }).from(page).where(eq(page.id, pageId));
  if (!row) throw new Error("Page disappeared after authorization");
  return { bookId: row.bookId, originalAssetId: row.drawing };
}

async function readPageVersions(ctx: AccessContext, pageId: string, slot: AiVersionSlot): Promise<PageAiVersions> {
  const { originalAssetId } = await pageOriginal(ctx, pageId);
  const rows = await ctx.db
    .select(versionColumns)
    .from(aiVersion)
    .where(and(eq(aiVersion.pageId, pageId), eq(aiVersion.slot, slot), versionShowable))
    .orderBy(asc(aiVersion.generatedAt), asc(aiVersion.id));
  const versions = current(rows, originalAssetId);
  return { pageId, slot, originalAssetId, versions, shown: shownFor(versions, originalAssetId) };
}

/**
 * Store an AI version of the page's picture next to the child's original
 * (SS-86), after the AI client released it (SS-83). Authorized as
 * `aiVersion.save` on the page: whoever may change it, with VPC and the
 * family's ai_features consent. The version:
 *
 * - must be made from the page's current original (`sourceAssetId`), a
 *   ready drawing: every AI call starts from the child's own drawing;
 * - must match a row of the page's AI-use log (feature, provider, model and
 *   time), so it was logged and counts in the book's credit;
 * - is never chosen: the page keeps showing the original until the child
 *   picks it;
 * - is `held` (SS-107): it isn't listed, shown or choosable until image
 *   moderation of the stored image (`moderateAsset`) passes it.
 *
 * Writes the image to R2 under a fresh random key, then the asset and the
 * version rows in one batch; if the batch fails the object is deleted again.
 */
export async function saveAiVersion(ctx: AccessContext, bucket: MediaBucket, input: NewAiVersion): Promise<AiVersionView> {
  const parsed = saveSchema.safeParse(input);
  if (!parsed.success) invalid(String(parsed.error.issues[0]?.path.join(".") ?? "input"));
  const { pageId, slot, sourceAssetId, provenance, image } = parsed.data;

  const resource = await loadPageResource(ctx.db, pageId);
  await authorize(ctx, "aiVersion.save", resource, { type: "page", id: pageId });
  if (resource === null) throw new Error("authorize() lets a missing page through");

  if (provenance.feature !== featureForSlot[slot]) invalid("provenance.feature");

  const { bookId, originalAssetId } = await pageOriginal(ctx, pageId);
  if (originalAssetId === null || originalAssetId !== sourceAssetId) invalid("sourceAssetId");
  const [source] = await ctx.db
    .select({ kind: asset.kind, status: asset.status })
    .from(asset)
    .where(and(eq(asset.id, sourceAssetId), eq(asset.familyId, resource.book.family.familyId)));
  if (!source || source.kind !== "drawing" || source.status !== "ready") invalid("sourceAssetId");

  const [logged] = await ctx.db
    .select({ id: aiUseLog.id })
    .from(aiUseLog)
    .where(
      and(
        eq(aiUseLog.pageId, pageId),
        eq(aiUseLog.feature, provenance.feature),
        eq(aiUseLog.provider, provenance.provider),
        eq(aiUseLog.model, provenance.model),
        eq(aiUseLog.occurredAt, provenance.generatedAt),
      ),
    )
    .limit(1);
  if (!logged) invalid("provenance");

  const now = new Date();
  const assetId = crypto.randomUUID();
  const versionId = crypto.randomUUID();
  const r2Key = newMediaKey("drawing");
  const stored = await bucket.put(r2Key, image.bytes, {
    httpMetadata: { contentType: image.contentType },
    onlyIf: { etagDoesNotMatch: "*" },
  });
  if (stored === null) throw new Error("A fresh media key already had an object");

  const child = ctx.actor.kind === "child" ? ctx.actor.childProfileId : null;
  const parent = ctx.actor.kind === "parent" ? ctx.actor.parentUserId : null;
  try {
    await ctx.db.batch([
      ctx.db.insert(asset).values({
        id: assetId,
        familyId: resource.book.family.familyId,
        bookId,
        kind: "drawing",
        status: "ready",
        r2Key,
        contentType: image.contentType,
        byteSize: image.bytes.byteLength,
        createdByParentUserId: parent,
        createdByChildProfileId: child,
        createdAt: now,
        // SS-107: hidden until image moderation of the stored image passes it
        // (`moderateAsset`), even though the AI client already moderated the output.
        moderationStatus: "held",
      }),
      ctx.db.insert(aiVersion).values({
        id: versionId,
        familyId: resource.book.family.familyId,
        bookId,
        pageId,
        slot,
        assetId,
        sourceAssetId,
        feature: provenance.feature,
        provider: provenance.provider,
        model: provenance.model,
        generatedAt: provenance.generatedAt,
        chosenAt: null,
        idleSince: now,
        createdAt: now,
      }),
    ]);
  } catch (error) {
    await bucket.delete(r2Key).catch(() => undefined);
    throw error;
  }

  return {
    id: versionId,
    pageId,
    slot,
    assetId,
    sourceAssetId,
    provenance: { feature: provenance.feature, provider: provenance.provider, model: provenance.model, generatedAt: provenance.generatedAt },
    chosen: false,
  };
}

const pageSlotSchema = z.object({ pageId: opaqueId, slot: z.enum(aiVersionSlots) }).strict();

/**
 * The page's original, its AI versions and what the page shows (SS-86), for
 * the Magic Polish picker and the editor's label. Authorized as
 * `aiVersion.read`: whoever may read the book.
 */
export async function listAiVersions(ctx: AccessContext, input: { readonly pageId: string; readonly slot: AiVersionSlot }): Promise<PageAiVersions> {
  const parsed = pageSlotSchema.safeParse(input);
  if (!parsed.success) invalid(String(parsed.error.issues[0]?.path[0] ?? "input"));
  const { pageId, slot } = parsed.data;
  const resource = await loadPageResource(ctx.db, pageId);
  await authorize(ctx, "aiVersion.read", resource, { type: "page", id: pageId });
  return readPageVersions(ctx, pageId, slot);
}

const chooseSchema = z.object({ pageId: opaqueId, slot: z.enum(aiVersionSlots), versionId: opaqueId }).strict();

/**
 * Put one AI version in the book in place of the original (SS-86). The
 * original stays stored and one tap (`keepOriginalDrawing`) brings it back.
 * Authorized as `aiVersion.choose`: whoever may change the page, with VPC and
 * ai_features consent. Only a version of this page made from its current
 * original can be chosen; anything else is invalid input and changes nothing.
 */
export async function chooseAiVersion(
  ctx: AccessContext,
  input: { readonly pageId: string; readonly slot: AiVersionSlot; readonly versionId: string },
): Promise<PageAiVersions> {
  const parsed = chooseSchema.safeParse(input);
  if (!parsed.success) invalid(String(parsed.error.issues[0]?.path[0] ?? "input"));
  const { pageId, slot, versionId } = parsed.data;
  const resource = await loadPageResource(ctx.db, pageId);
  await authorize(ctx, "aiVersion.choose", resource, { type: "page", id: pageId });

  const now = new Date();
  // The version is eligible when the batch runs: on this page and slot, made from the current original.
  // And its image passed image moderation (SS-107): a held or blocked one can't be put in the book.
  const eligible = sql`EXISTS (SELECT 1 FROM ai_version v JOIN page p ON p.id = v.page_id JOIN asset a ON a.id = v.asset_id
    WHERE v.id = ${versionId} AND v.page_id = ${pageId} AND v.slot = ${slot} AND ${versionIsCurrent("v", "p")}
      AND ${inArray(sql`a.moderation_status`, [...displayableModerationStatuses])})`;
  const [, , , chosen] = await ctx.db.batch([
    // SS-76: the page as it was, right before an AI change, so it can be put back.
    ...pageSnapshotStatements(ctx.db, pageId, { reason: "before_ai", changes: eligible, always: true }, now.getTime()),
    // Un-choose the current one first: one chosen version per page slot (unique index).
    ctx.db
      .update(aiVersion)
      .set({ chosenAt: null, idleSince: now })
      .where(and(eq(aiVersion.pageId, pageId), eq(aiVersion.slot, slot), isNotNull(aiVersion.chosenAt), sql`${aiVersion.id} <> ${versionId}`, eligible)),
    ctx.db
      .update(aiVersion)
      .set({ chosenAt: now })
      .where(and(eq(aiVersion.id, versionId), isNull(aiVersion.chosenAt), eligible))
      .returning({ id: aiVersion.id }),
    ctx.db.update(book).set({ lastEditedAt: now }).where(and(eq(book.id, sql`(SELECT book_id FROM page WHERE id = ${pageId})`), eligible)),
  ]);
  const state = await readPageVersions(ctx, pageId, slot);
  if (chosen.length === 0 && !state.versions.some((v) => v.id === versionId && v.chosen)) invalid("versionId");
  return state;
}

/**
 * One-tap undo (SS-86): put the child's original back in the book. The AI
 * versions stay available to pick again until the retention rule deletes
 * them. Authorized as `aiVersion.keepOriginal`: whoever may change the page,
 * with VPC, and never gated on ai_features consent, so a parent who turns the
 * AI helpers off can still undo.
 */
export async function keepOriginalDrawing(ctx: AccessContext, input: { readonly pageId: string; readonly slot: AiVersionSlot }): Promise<PageAiVersions> {
  const parsed = pageSlotSchema.safeParse(input);
  if (!parsed.success) invalid(String(parsed.error.issues[0]?.path[0] ?? "input"));
  const { pageId, slot } = parsed.data;
  const resource = await loadPageResource(ctx.db, pageId);
  await authorize(ctx, "aiVersion.keepOriginal", resource, { type: "page", id: pageId });

  const now = new Date();
  const [cleared] = await ctx.db.batch([
    ctx.db
      .update(aiVersion)
      .set({ chosenAt: null, idleSince: now })
      .where(and(eq(aiVersion.pageId, pageId), eq(aiVersion.slot, slot), isNotNull(aiVersion.chosenAt)))
      .returning({ id: aiVersion.id }),
  ]);
  if (cleared.length > 0) {
    await ctx.db.update(book).set({ lastEditedAt: now }).where(eq(book.id, sql`(SELECT book_id FROM page WHERE id = ${pageId})`));
  }
  return readPageVersions(ctx, pageId, slot);
}

export interface PageAiState {
  readonly pageId: string;
  readonly position: number;
  /**
   * The page credit says "polished with AI helpers" (SS-172): the AI-use log
   * has a credited helper (`aiCreditFeatures`) that doesn't make AI versions
   * (Story Coach, the word helper) on this page, or the picture shown is an AI
   * version. A Magic Polish call alone doesn't count: when the child keeps
   * their own drawing, the picture's credit stays theirs.
   */
  readonly usedAiHelpers: boolean;
  /** The page credit says "some words drafted by AI" (SS-240): see `creditedAiUse`. */
  readonly wordsDraftedByAi: boolean;
  /** AI made the picture shown from the page's words (SS-237), on a layout that shows one: the picture credit is the AI helper's, not a person's. */
  readonly aiMadePicture: boolean;
  /** What the page's picture shows. An AI version gets the "AI helper" label in the editor, preview, flipbook and print. */
  readonly picture: ShownPicture;
}

export interface BookAiState {
  readonly bookId: string;
  /**
   * The book credit's "polished with AI helpers" (product plan §1, §3.4): true
   * when any page's `usedAiHelpers` is. Generated from the AI-use log and the
   * chosen AI versions only; nobody can set or clear it. "Keep my drawing"
   * (`keepOriginalDrawing`) returns a Magic Polish page's credit to the child
   * (SS-172, user decision 2026-12-14). The log itself still keeps every call.
   */
  readonly polishedWithAiHelpers: boolean;
  /** The book credit's "some words drafted by AI" (SS-240): any page's `wordsDraftedByAi`. */
  readonly wordsDraftedByAi: boolean;
  /** The book credit names an AI helper for pictures (SS-237): true when any page's `aiMadePicture` is. */
  readonly aiMadePictures: boolean;
  readonly pages: readonly PageAiState[];
}

/**
 * The credited helpers whose log rows count by themselves. The features that
 * make AI versions (Magic Polish) count only through the version the page
 * shows, so the credit follows the picture the child keeps (SS-172).
 */
export const loggedCreditFeatures = aiCreditFeatures.filter((f) => !(aiVersionFeatures as readonly string[]).includes(f));

/** The credited features that draft a page's words (SS-235, SS-238). */
const draftFeatures: ReadonlySet<string> = new Set(["page_draft", "story_draft"]);

/** Every AI-use feature the book's credits read. */
export const creditReadFeatures = [...loggedCreditFeatures, "draft_kept"] as const;

/**
 * Which pages the AI-use log credits to AI, and how (SS-240, owner decision
 * 2026-12-26). In a child's or family book, a page whose author kept an AI
 * draft says "some words drafted by AI", and the calls that made the drafts
 * no longer count as polishing. A draft nobody kept still counts as help. A
 * parent-written book says "polished with AI helpers" for all of it (owner
 * decision, 2026-12-24).
 */
export function creditedAiUse(mode: string, uses: readonly { readonly pageId: string; readonly feature: string }[]): { readonly polished: ReadonlySet<string>; readonly drafted: ReadonlySet<string> } {
  // Kept drafts count too: the call that made a story draft is logged on one page, which may be gone.
  if (mode === "parent") return { polished: new Set(uses.map((u) => u.pageId)), drafted: new Set() };
  const drafted = new Set(uses.filter((u) => u.feature === "draft_kept").map((u) => u.pageId));
  const polished = uses.filter((u) => u.feature !== "draft_kept" && (drafted.size === 0 || !draftFeatures.has(u.feature)));
  return { polished: new Set(polished.map((u) => u.pageId)), drafted };
}

/**
 * The book's AI state (SS-86, SS-172), for the editor, the preview, the
 * credits (SS-92) and the print credit page: per page, whether AI helpers
 * shaped it (from the AI-use log and the picture shown) and which picture it
 * shows, and for the book, the honest "polished with AI helpers" credit.
 * Authorized as `book.read`.
 */
export async function getBookAiState(ctx: AccessContext, bookId: string): Promise<BookAiState> {
  const id = opaqueId.safeParse(bookId);
  if (!id.success) invalid("bookId");
  const resource = await loadBookResource(ctx.db, id.data);
  await authorize(ctx, "book.read", resource, { type: "book", id: id.data });
  return loadBookAiState(ctx.db, id.data);
}

/** The read itself, for a caller that has authorized it (`getBookAiState`, the shared copy of SS-103). Internal, not exported from the package. */
export async function loadBookAiState(db: Database, bookId: string): Promise<BookAiState> {
  const pages = await db
    .select({ id: page.id, position: page.position, layout: page.layout, drawing: page.drawingAssetId })
    .from(page)
    .where(eq(page.bookId, bookId))
    .orderBy(asc(page.position));
  const used = await db
    .selectDistinct({ pageId: aiUseLog.pageId, feature: aiUseLog.feature, mode: book.mode })
    .from(aiUseLog)
    .innerJoin(book, eq(book.id, aiUseLog.bookId))
    .where(and(eq(aiUseLog.bookId, bookId), inArray(aiUseLog.feature, [...creditReadFeatures]), not(draftUndone)));
  const pageIds = pages.map((p) => p.id);
  const onPages = new Set(pageIds);
  const { polished, drafted } = creditedAiUse(used[0]?.mode ?? "kid", used.filter((u) => onPages.has(u.pageId)));
  const chosen =
    pageIds.length === 0
      ? []
      : await db
          .select(versionColumns)
          .from(aiVersion)
          .where(and(eq(aiVersion.bookId, bookId), eq(aiVersion.slot, "drawing"), isNotNull(aiVersion.chosenAt), versionShowable));

  const states: PageAiState[] = pages.map((p) => {
    const versions = current(
      chosen.filter((v) => v.pageId === p.id),
      p.drawing,
    );
    const picture = shownFor(versions, p.drawing);
    const fromWords = picture.kind === "ai_version" && picture.version.provenance.feature === "page_picture";
    // A words-only page keeps its picture but shows none, so it credits none.
    const aiMadePicture = fromWords && layoutHasPicture(p.layout);
    return { pageId: p.id, position: p.position, usedAiHelpers: polished.has(p.id) || (picture.kind === "ai_version" && !fromWords), wordsDraftedByAi: drafted.has(p.id), aiMadePicture, picture };
  });
  return { bookId, polishedWithAiHelpers: states.some((s) => s.usedAiHelpers), wordsDraftedByAi: drafted.size > 0, aiMadePictures: states.some((s) => s.aiMadePicture), pages: states };
}
