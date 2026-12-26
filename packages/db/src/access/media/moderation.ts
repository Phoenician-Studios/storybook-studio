import { and, eq, inArray, isNotNull, sql, type SQL } from "drizzle-orm";
import { aiVersion, asset, assetModerationNotes, assetModerationStatuses, cover, moderationCategories, moderationFlag, page } from "../../schema";
import { authorize } from "../authorize";
import { versionIsCurrent } from "../currentVersion";
import type { AccessContext } from "../context";
import { InvalidInputError } from "../errors";
import { loadAssetResource, loadBookResource } from "../loaders";
import type { MediaContext } from "./context";

// Image moderation of stored assets (SS-107). Product plan §6 and §3.3a, the
// SS-107 acceptance criteria: every upload, drawing export and AI image is
// moderated before it is shown or printed; blocked items are hidden and go to
// the staff review queue (SS-110).
//
// Each asset carries `moderation_status` (schema/enums.ts,
// `assetModerationStatuses`). `moderationAllowsDisplay` below is the one rule
// for what may be shown or printed; every path that serves, lists or prints
// an image asks it (issue.ts, serve.ts, shownPictures.ts, the release gate).
//
// `moderateAsset` checks one stored image with the moderator the boundary
// passes in (packages/ai `serverImageModerator`: Azure AI Content Safety
// behind AI Gateway, the signed-terms and allowlist gates and the
// `image-moderation` flag). Until that vendor is signed and switched on, the
// moderator says `unavailable` and nothing changes: an `unchecked` drawing
// stays as it is, a `held` upload or AI image stays hidden.
//
// A flag holds the category, the asset, its page or book and the time; never
// the image or anything about it. The image stays where it is (R2, hidden)
// so a reviewer can look at it through `issueReviewPictureUrl`, and goes
// with its book, page or family like any asset.

export type AssetModerationStatus = (typeof assetModerationStatuses)[number];
type ModerationCategory = (typeof moderationCategories)[number];

/**
 * Whether an image may be shown to the family or printed. `held` and
 * `blocked` never are. `unchecked` is, for now: children's own canvas
 * drawings and every asset from before SS-107 (interim, the user's decision
 * on drawings while moderation is switched off; docs/image-moderation.md).
 * Staff see hidden images only through the review queue.
 */
export function moderationAllowsDisplay(status: AssetModerationStatus): boolean {
  return status === "passed" || status === "unchecked";
}

/** The statuses `moderationAllowsDisplay` lets through, for SQL filters. */
export const displayableModerationStatuses: readonly AssetModerationStatus[] = assetModerationStatuses.filter(moderationAllowsDisplay);

/** Statuses that hide an image: never shown or printed. */
const hiddenStatuses = assetModerationStatuses.filter((s) => !moderationAllowsDisplay(s));

/**
 * SQL: the book's pages or front cover show an image moderation hides (a
 * `held` or `blocked` original or cover picture). Such a book can't be
 * approved, printed or downloaded as a PDF until a reviewer decides or the
 * picture changes. (A chosen AI version that is hidden is never the page's
 * picture: shownPictures.ts falls back to the original.)
 */
export function hiddenPictureInBook(bookId: string | SQL, options: ReleasePictureOptions = {}): SQL {
  const mustPass = options.picturesMustPass === true;
  const holding = mustPass ? [...hiddenStatuses, "unchecked"] : [...hiddenStatuses];
  // A chosen AI version that is hidden is never the page's picture (the
  // original shows instead), so only an `unchecked` one holds, and only while
  // pictures must pass (Codex, PR #87): it is what the page would show.
  const chosenUnchecked = mustPass
    ? sql`OR EXISTS (SELECT 1 FROM ai_version hv JOIN page hp ON hp.id = hv.page_id JOIN asset ha ON ha.id = hv.asset_id
        WHERE hp.book_id = ${bookId} AND hv.chosen_at IS NOT NULL AND ${versionIsCurrent("hv", "hp")}
          AND ha.moderation_status = 'unchecked')`
    : sql``;
  return sql`(EXISTS (SELECT 1 FROM page hp JOIN asset ha ON ha.id = hp.drawing_asset_id
      WHERE hp.book_id = ${bookId} AND ${inArray(sql`ha.moderation_status`, holding)})
    OR EXISTS (SELECT 1 FROM cover hc JOIN asset ha ON ha.id = hc.front_image_asset_id
      WHERE hc.book_id = ${bookId} AND ${inArray(sql`ha.moderation_status`, holding)})
    ${chosenUnchecked})`;
}

/**
 * How the release gate treats pictures (SS-107, the user's decision
 * 2026-12-17, option A). `picturesMustPass`: image moderation is switched on
 * for the family (`ImageModerator.enabledFor`), so every picture the book
 * shows must have passed it: an `unchecked` one (a drawing saved before the
 * switch-on, or one whose check failed) holds the release too. The boundary
 * runs `moderateBookPictures` first, so older drawings get their check.
 */
export interface ReleasePictureOptions {
  readonly picturesMustPass?: boolean;
}

/**
 * What the moderator says about one image. Structural, so this package
 * doesn't depend on packages/ai; `serverImageModerator` fits it.
 */
export interface AssetImageModerator {
  /** True while moderation is switched on for the family (a signed vendor and the flag). Off: nothing is read or sent. */
  enabledFor(scope: { readonly familyId: string }): Promise<boolean>;
  check(
    image: { readonly bytes: Uint8Array; readonly contentType: string },
    scope: { readonly familyId: string },
  ): Promise<
    | { readonly outcome: "passed"; readonly note?: string }
    | { readonly outcome: "flagged"; readonly category: string; readonly severity?: string }
    | { readonly outcome: "unavailable"; readonly reason: string }
  >;
}

/** Largest image read from R2 for moderation; larger ones can't be checked (Azure takes 4 MB). */
export const maxModerationReadBytes = 4 * 1024 * 1024;

const imageTypes: ReadonlySet<string> = new Set(["image/png", "image/jpeg", "image/webp"]);

/** The asset's moderation state after the check. Never says what was found. */
export interface AssetModerationOutcome {
  readonly status: AssetModerationStatus;
}

function isCategory(value: string): value is ModerationCategory {
  return (moderationCategories as readonly string[]).includes(value);
}

function isNote(value: string): value is (typeof assetModerationNotes)[number] {
  return (assetModerationNotes as readonly string[]).includes(value);
}

/**
 * Check one stored image (`asset.moderate`: whoever stored it, or the
 * family's parent; VPC). Only a book's ready image that is `unchecked` or
 * `held` is checked; anything already decided is returned as it is, so a
 * repeat is harmless. Family-level pictures (the character library, SS-75)
 * aren't checked here: a placed character is part of the page drawing, which
 * is.
 *
 * - `passed`: marked `passed`, with what moderation noted for the parent, if
 *   anything (`moderation_note`, SS-205). A note already there stays. The
 *   parent is shown noted pictures before they approve (notedPictures.ts).
 * - `flagged`: marked `blocked` and an open `moderation_flag` (source
 *   `image_moderation`, the category, the asset and its page) in the same
 *   batch, for the staff review queue. The open flag holds the book's
 *   release (approval, print, PDF, share) until a reviewer decides.
 * - `unavailable` (switched off, no signed vendor, a failed call): nothing
 *   changes. While moderation is on, an image it can't check (too big,
 *   bytes that aren't the claimed type) gets an open flag (category `other`)
 *   for a person, and keeps its state until they decide.
 */
export async function moderateAsset(
  ctx: AccessContext,
  media: MediaContext,
  moderator: AssetImageModerator,
  assetId: string,
): Promise<AssetModerationOutcome> {
  if (typeof assetId !== "string" || assetId.length === 0 || assetId.length > 64) throw new InvalidInputError("assetId");
  const resource = await loadAssetResource(ctx.db, assetId);
  await authorize(ctx, "asset.moderate", resource, { type: "asset", id: assetId });
  if (resource === null) throw new Error("authorize() lets a missing asset through");

  return moderateStoredAsset(ctx, media, moderator, assetId, resource.family.familyId);
}

/**
 * The check itself, for an asset of `familyId` the caller has authorized:
 * `moderateAsset` (`asset.moderate`), or the Magic Polish job for the AI
 * versions it stored (`magicPolish.run`, SS-83). Internal, not exported from
 * the package.
 */
export async function moderateStoredAsset(
  ctx: AccessContext,
  media: Pick<MediaContext, "bucket">,
  moderator: AssetImageModerator,
  assetId: string,
  familyId: string,
): Promise<AssetModerationOutcome> {
  const [row] = await ctx.db
    .select({
      key: asset.r2Key,
      bookId: asset.bookId,
      status: asset.status,
      contentType: asset.contentType,
      byteSize: asset.byteSize,
      moderation: asset.moderationStatus,
    })
    .from(asset)
    .where(eq(asset.id, assetId));
  if (!row) throw new Error("Asset disappeared after authorization");
  if (row.bookId === null || row.status !== "ready" || !imageTypes.has(row.contentType)) throw new InvalidInputError("asset");
  if (row.moderation !== "unchecked" && row.moderation !== "held") return { status: row.moderation };

  // Switched off: nothing is read or sent, and nothing changes.
  if (!(await moderator.enabledFor({ familyId }))) return { status: row.moderation };
  const bookId = row.bookId;
  // An image moderation can't check (too big for the vendor, or bytes that
  // aren't the image type it claims) goes to a person instead (code-review,
  // PR #87): an open flag in the staff queue, so the book isn't held with
  // nobody able to clear it. The image keeps its state until they decide.
  const toAPerson = async (): Promise<AssetModerationOutcome> => {
    const pageId = await pageOfAsset(ctx, assetId, bookId);
    await ctx.db.insert(moderationFlag).select(sql`
      SELECT ${crypto.randomUUID()}, ${familyId}, ${bookId}, ${pageId}, ${assetId},
        'image_moderation', 'other', NULL, NULL, 'open', NULL, ${Date.now()}, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL
      WHERE NOT EXISTS (
        SELECT 1 FROM moderation_flag WHERE moderation_flag.asset_id = ${assetId} AND moderation_flag.source = 'image_moderation' AND moderation_flag.status = 'open'
      )`);
    return { status: await currentStatus(ctx, assetId) };
  };

  // Too big to check: don't read it into memory; a person looks instead.
  if (row.byteSize !== null && row.byteSize > maxModerationReadBytes) return toAPerson();
  const object = await media.bucket.get(row.key);
  if (object === null) return { status: row.moderation };
  const bytes = new Uint8Array(await new Response(object.body).arrayBuffer());

  const result = await moderator.check({ bytes, contentType: row.contentType }, { familyId });
  const now = new Date();
  const undecided = inArray(asset.moderationStatus, ["unchecked", "held"]);
  if (result.outcome === "unavailable" && (result.reason === "image_too_large" || result.reason === "unsupported_image")) return toAPerson();

  if (result.outcome === "passed") {
    const note = result.note ?? null;
    // A note this app doesn't know can't be explained to the parent, so a person looks instead.
    if (note !== null && !isNote(note)) return toAPerson();
    const updated = await ctx.db
      .update(asset)
      .set({ moderationStatus: "passed", moderatedAt: now, ...(note === null ? {} : { moderationNote: note }) })
      .where(and(eq(asset.id, assetId), undecided))
      .returning({ status: asset.moderationStatus });
    return { status: updated[0]?.status ?? (await currentStatus(ctx, assetId)) };
  }
  if (result.outcome !== "flagged") return { status: row.moderation };

  const category: ModerationCategory = isCategory(result.category) ? result.category : "unsafe_image";
  const pageId = await pageOfAsset(ctx, assetId, row.bookId);
  const at = now.getTime();
  await ctx.db.batch([
    ctx.db
      .update(asset)
      .set({ moderationStatus: "blocked", moderatedAt: now })
      .where(and(eq(asset.id, assetId), undecided)),
    // One open image flag per asset. Inserted only if this batch blocked it
    // (moderated_at is this check's time), so a concurrent check can't add a second.
    // insert().select() lists every column in schema order (schema/safety.ts).
    ctx.db.insert(moderationFlag).select(sql`
      SELECT ${crypto.randomUUID()}, ${familyId}, ${row.bookId}, ${pageId}, ${assetId},
        'image_moderation', ${category}, NULL, NULL, 'open', NULL, ${at}, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL
      WHERE EXISTS (SELECT 1 FROM asset WHERE asset.id = ${assetId} AND asset.moderation_status = 'blocked' AND asset.moderated_at = ${at})
        AND NOT EXISTS (
          SELECT 1 FROM moderation_flag WHERE moderation_flag.asset_id = ${assetId} AND moderation_flag.source = 'image_moderation' AND moderation_flag.status = 'open'
        )`),
  ]);
  return { status: await currentStatus(ctx, assetId) };
}

async function currentStatus(ctx: AccessContext, assetId: string): Promise<AssetModerationStatus> {
  const [row] = await ctx.db.select({ s: asset.moderationStatus }).from(asset).where(eq(asset.id, assetId));
  if (!row) throw new InvalidInputError("asset");
  return row.s;
}

/**
 * Check every picture the book shows that hasn't been checked yet (its pages'
 * drawings, the chosen AI versions made from them, and the front cover's
 * picture), before a release while moderation
 * is on (SS-107: drawings saved before the switch-on included). Authorized
 * as `book.read` on the book, then `asset.moderate` on each picture (the
 * family's parent may for any of them). Returns how many are still not
 * passed: then the release stays held.
 */
export async function moderateBookPictures(
  ctx: AccessContext,
  media: MediaContext,
  moderator: AssetImageModerator,
  bookId: string,
): Promise<{ readonly notPassed: number }> {
  if (typeof bookId !== "string" || bookId.length === 0 || bookId.length > 64) throw new InvalidInputError("bookId");
  const resource = await loadBookResource(ctx.db, bookId);
  await authorize(ctx, "book.read", resource, { type: "book", id: bookId });

  const [pages, covers, chosen] = await ctx.db.batch([
    ctx.db
      .select({ id: asset.id, status: asset.moderationStatus })
      .from(page)
      .innerJoin(asset, eq(asset.id, page.drawingAssetId))
      .where(eq(page.bookId, bookId)),
    ctx.db
      .select({ id: asset.id, status: asset.moderationStatus })
      .from(cover)
      .innerJoin(asset, eq(asset.id, cover.frontImageAssetId))
      .where(eq(cover.bookId, bookId)),
    // Chosen AI versions made from the page's current drawing (Codex, PR #87): what those pages show.
    ctx.db
      .select({ id: asset.id, status: asset.moderationStatus })
      .from(aiVersion)
      .innerJoin(page, eq(page.id, aiVersion.pageId))
      .innerJoin(asset, eq(asset.id, aiVersion.assetId))
      .where(and(eq(page.bookId, bookId), isNotNull(aiVersion.chosenAt), versionIsCurrent("ai_version", "page"))),
  ]);
  // A chosen version that is held or blocked isn't shown (the original is), so it doesn't count against the book.
  const shownChosen = chosen.filter((c) => c.status === "unchecked" || c.status === "passed");
  const pictures = new Map([...pages, ...covers, ...shownChosen].map((p) => [p.id, p.status]));
  let notPassed = 0;
  for (const [id, status] of pictures) {
    // One picture that can't be checked (a refused or failed check) counts as not passed; the rest are still checked.
    let after: AssetModerationStatus = status;
    if (status === "unchecked" || status === "held") {
      try {
        after = (await moderateAsset(ctx, media, moderator, id)).status;
      } catch {
        after = status;
      }
    }
    if (after !== "passed") notPassed += 1;
  }
  return { notPassed };
}

/** The page an image belongs to (its drawing, or an AI version of its picture), or null (a cover image). */
async function pageOfAsset(ctx: AccessContext, assetId: string, bookId: string): Promise<string | null> {
  const [[drawn], [version], [onCover]] = await ctx.db.batch([
    ctx.db.select({ id: page.id }).from(page).where(and(eq(page.drawingAssetId, assetId), eq(page.bookId, bookId))).limit(1),
    ctx.db.select({ id: aiVersion.pageId }).from(aiVersion).where(eq(aiVersion.assetId, assetId)).limit(1),
    ctx.db.select({ id: cover.id }).from(cover).where(and(eq(cover.frontImageAssetId, assetId), eq(cover.bookId, bookId))).limit(1),
  ]);
  if (onCover !== undefined && drawn === undefined && version === undefined) return null;
  return drawn?.id ?? version?.id ?? null;
}
