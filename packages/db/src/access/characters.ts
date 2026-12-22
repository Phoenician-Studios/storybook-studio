import { can, retentionPeriods } from "@storybook-studio/policy";
import { and, asc, eq, sql } from "drizzle-orm";
import { asset, character, contributor, family } from "../schema";
import { authorize } from "./authorize";
import { DeletionOnHoldError, isOnLegalHold, notOnLegalHold } from "./childDeletion";
import type { AccessContext } from "./context";
import { InvalidInputError } from "./errors";
import { loadAssetResource, loadBookResource, loadFamilyScope, loadPageResource } from "./loaders";
import { clock, type MediaBucket, type MediaContext } from "./media/context";
import { importSigningKey } from "./media/tokens";
import { signAssetDownload, signAssetUpload, type SignedUrl } from "./media/issue";
import { newMediaKey } from "./media/keys";
import { purgeQueuedMedia, queueAssetMedia } from "./media/purge";
import type { RetentionPurgeResult } from "./retention/purge";
import { nightlyLimit } from "./retention/shared";

// The family's character library (SS-75, product plan §3.3): a drawing, or
// part of one, saved once to place again on any page of the family's books.
// Not AI and never a face: the picture is the child's own drawn pixels, cut
// out in the editor. Placing a character draws it into the page's picture,
// which saves through `setPageDrawing` as any other drawing (`page.illustrate`,
// page history, the content-revision triggers), so this module only keeps the
// library: save, list, remove, and the nightly clean-up of unfinished saves.
// See docs/character-library.md.

/** Most characters a family keeps. Saving one more is refused until one is removed. */
export const maxCharactersPerFamily = 60;

/** Largest character picture accepted, in bytes. The editor trims and scales it well below this. */
export const maxCharacterBytes = 4 * 1024 * 1024;

/** The only picture type a character is saved as: PNG keeps the transparent background. */
export const characterContentType = "image/png";

export interface CharacterUploadTicket extends SignedUrl {
  readonly characterId: string;
}

export interface CharacterView {
  readonly id: string;
  /** A short-lived signed URL to the picture (same origin). */
  readonly imageUrl: string;
  readonly expiresAt: Date;
  readonly savedAt: Date;
  /** Whether this actor may remove it: the family's parent, or the child who saved it. */
  readonly canRemove: boolean;
}

/**
 * Start saving a character from a page's drawing: registers the picture as a
 * `pending` family-level asset and returns a signed URL to PUT the PNG to.
 * The character shows in the library once its bytes have arrived.
 *
 * Needs `page.read` on the page it is cut from and `character.create` on the
 * page's family (its parents and children, with VPC; never an invited
 * co-author). The character goes with the child whose drawing it is: the
 * child saving it, or else the child credited with the page's picture.
 */
export async function createCharacterUpload(
  ctx: AccessContext,
  media: MediaContext,
  pageId: string,
  input: { readonly contentType: string; readonly byteSize: number },
): Promise<CharacterUploadTicket> {
  const pageResource = await loadPageResource(ctx.db, pageId);
  await authorize(ctx, "page.read", pageResource, { type: "page", id: pageId });
  if (pageResource === null) throw new Error("authorize() lets a missing page through");
  const familyScope = pageResource.book.family;
  const familyId = familyScope.familyId;
  await authorize(ctx, "character.create", { type: "family", family: familyScope }, { type: "character", id: null });

  if (input.contentType !== characterContentType) throw new InvalidInputError("contentType");
  if (!Number.isInteger(input.byteSize) || input.byteSize <= 0 || input.byteSize > maxCharacterBytes) {
    throw new InvalidInputError("byteSize");
  }

  const creator =
    ctx.actor.kind === "parent"
      ? { createdByParentUserId: ctx.actor.parentUserId }
      : ctx.actor.kind === "child"
        ? { createdByChildProfileId: ctx.actor.childProfileId }
        : null;
  if (creator === null) throw new Error("Policy allowed character.create for a non-family actor");

  // Whose drawing it is: the child saving it, else the child credited with the page's picture.
  let childProfileId: string | null = ctx.actor.kind === "child" ? ctx.actor.childProfileId : null;
  if (childProfileId === null) {
    const [illustrator] = await ctx.db
      .select({ childProfileId: contributor.childProfileId })
      .from(contributor)
      .where(sql`${contributor.id} = (SELECT illustrator_contributor_id FROM page WHERE id = ${pageId})`);
    childProfileId = illustrator?.childProfileId ?? null;
  }

  // Check the secret before writing the rows, so a misconfigured Worker leaves nothing behind.
  await importSigningKey(media.signingSecret);
  const assetId = crypto.randomUUID();
  const characterId = crypto.randomUUID();
  const r2Key = newMediaKey("drawing");
  const now = new Date(clock(media));

  // Both rows land only while the family is under the limit, checked in SQL when the batch runs.
  const underLimit = sql`(SELECT count(*) FROM character WHERE family_id = ${familyId}) < ${maxCharactersPerFamily}`;
  const [insertedAsset] = await ctx.db.batch([
    ctx.db
      .insert(asset)
      .select(
        sql`SELECT ${assetId}, ${familyId}, NULL, 'drawing', 'pending', ${r2Key}, ${characterContentType}, ${input.byteSize},
          ${creator.createdByParentUserId ?? null}, ${creator.createdByChildProfileId ?? null}, NULL, ${now.getTime()},
          'unchecked', NULL, NULL
          WHERE ${underLimit}`,
      )
      .returning({ id: asset.id }),
    ctx.db
      .insert(character)
      .select(sql`SELECT ${characterId}, ${familyId}, ${assetId}, ${childProfileId}, ${now.getTime()} WHERE EXISTS (SELECT 1 FROM asset WHERE id = ${assetId})`),
  ]);
  if (insertedAsset.length === 0) throw new InvalidInputError("limit");

  const signed = await signAssetUpload(media, assetId, r2Key, characterContentType, input.byteSize);
  return { characterId, ...signed };
}

/**
 * The family's characters for the editor of one of its books, newest first,
 * each with a fresh signed URL to its picture. Needs `book.read` and
 * `character.list` on the book's family: a co-author from another family
 * never sees it. Only characters whose picture finished uploading.
 */
export async function listCharacters(ctx: AccessContext, media: MediaContext, bookId: string): Promise<readonly CharacterView[]> {
  const bookResource = await loadBookResource(ctx.db, bookId);
  await authorize(ctx, "book.read", bookResource, { type: "book", id: bookId });
  if (bookResource === null) throw new Error("authorize() lets a missing book through");
  const familyScope = bookResource.family;
  await authorize(ctx, "character.list", { type: "family", family: familyScope }, { type: "family", id: familyScope.familyId });

  const rows = await ctx.db
    .select({
      id: character.id,
      assetId: asset.id,
      r2Key: asset.r2Key,
      savedAt: character.createdAt,
      parentUserId: asset.createdByParentUserId,
      childProfileId: asset.createdByChildProfileId,
    })
    .from(character)
    .innerJoin(asset, eq(asset.id, character.assetId))
    .where(and(eq(character.familyId, familyScope.familyId), eq(asset.familyId, familyScope.familyId), eq(asset.status, "ready")))
    .orderBy(sql`${character.createdAt} DESC`, asc(character.id));

  const views: CharacterView[] = [];
  for (const row of rows) {
    const createdBy =
      row.parentUserId !== null
        ? ({ kind: "parent", parentUserId: row.parentUserId } as const)
        : row.childProfileId !== null
          ? ({ kind: "child", childProfileId: row.childProfileId } as const)
          : null;
    const signed = await signAssetDownload(media, row.assetId, row.r2Key);
    views.push({
      id: row.id,
      imageUrl: signed.url,
      expiresAt: signed.expiresAt,
      savedAt: row.savedAt,
      canRemove: can(ctx.actor, "asset.delete", { type: "asset", family: familyScope, assetId: row.assetId, book: null, createdBy }),
    });
  }
  return views;
}

/**
 * Remove a character from the library, as `asset.delete` on its picture:
 * the family's parent, or the child who saved it. The picture and its R2
 * object go in the same batch (the `character` row cascades). Pages it was
 * placed on keep it: it is part of their pictures. Refused while the family
 * is on legal hold (`DeletionOnHoldError`; the boundary never says why).
 */
export async function deleteCharacter(ctx: AccessContext, bucket: MediaBucket, characterId: string): Promise<void> {
  if (typeof characterId !== "string" || characterId.length === 0 || characterId.length > 64) throw new InvalidInputError("characterId");
  const [row] = await ctx.db.select({ assetId: character.assetId, familyId: character.familyId }).from(character).where(eq(character.id, characterId));
  const resource = row ? await loadAssetResource(ctx.db, row.assetId) : null;
  await authorize(ctx, "asset.delete", resource, { type: "character", id: characterId });
  if (!row || resource === null) throw new Error("authorize() lets a missing character through");

  const requestId = crypto.randomUUID();
  const condition = sql`asset.id = ${row.assetId} AND asset.family_id = ${row.familyId} AND ${notOnLegalHold(row.familyId)}`;
  const [, removed] = await ctx.db.batch([queueAssetMedia(ctx.db, requestId, condition), ctx.db.delete(asset).where(condition).returning({ id: asset.id })]);
  if (removed.length === 0 && (await isOnLegalHold(ctx.db, row.familyId))) throw new DeletionOnHoldError();
  await purgeQueuedMedia(ctx.db, bucket, requestId);
}

/**
 * Characters whose picture never finished uploading (the tab closed, the
 * upload failed): the `pending` picture and the character row, once older
 * than `characterUploadUnfinishedHours`. Retention job only; families on
 * legal hold are skipped and counted.
 */
export async function purgeUnfinishedCharacters(ctx: AccessContext, bucket: MediaBucket, now: number = Date.now()): Promise<RetentionPurgeResult> {
  const cutoff = now - retentionPeriods.characterUploadUnfinishedHours * 3_600_000;
  const due = sql`asset.status = 'pending' AND asset.created_at <= ${cutoff} AND asset.id IN (SELECT asset_id FROM character)`;
  const heldRow = await ctx.db.get<{ n: number } | undefined>(
    sql`SELECT count(*) AS n FROM asset JOIN family f ON f.id = asset.family_id WHERE ${due} AND f.legal_hold`,
  );
  const families = await ctx.db
    .selectDistinct({ familyId: asset.familyId })
    .from(asset)
    .innerJoin(family, eq(family.id, asset.familyId))
    .where(sql`${due} AND NOT ${family.legalHold}`)
    .limit(nightlyLimit);
  let deleted = 0;
  let filesPending = 0;
  for (const { familyId } of families) {
    const scope = await loadFamilyScope(ctx.db, familyId);
    await authorize(ctx, "retention.purgeFamilyData", { type: "family", family: scope }, { type: "character", id: null });
    const condition = sql`asset.family_id = ${familyId} AND ${due} AND ${notOnLegalHold(familyId)}`;
    const requestId = crypto.randomUUID();
    const [, removed] = await ctx.db.batch([queueAssetMedia(ctx.db, requestId, condition), ctx.db.delete(asset).where(condition).returning({ id: asset.id })]);
    deleted += removed.length;
    filesPending += await purgeQueuedMedia(ctx.db, bucket, requestId);
  }
  return { deleted, held: Number(heldRow?.n ?? 0), filesPending };
}
