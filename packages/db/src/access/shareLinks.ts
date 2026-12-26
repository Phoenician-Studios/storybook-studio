import { layoutHasPicture, layoutHasText, type LayoutId } from "@storybook-studio/book-layout";
import { daysToMs, decide, retentionPeriods, type SharedBookResource, type VisitorActor } from "@storybook-studio/policy";
import { maskPersonalInfo } from "@storybook-studio/text-scan";
import { and, asc, desc, eq, gt, inArray, isNotNull, isNull, lte, or, sql, type SQL } from "drizzle-orm";
import { asset, auditLog, book, page, shareLink } from "../schema";
import { authorize } from "./authorize";
import { loadBookCredits } from "./bookCredits";
import { isGranted } from "./consent/writes";
import type { AccessContext } from "./context";
import type { Database } from "./db";
import { AccessDeniedError, InvalidInputError } from "./errors";
import { loadBookResource, loadFamilyScope } from "./loaders";
import { clock, type MediaContext } from "./media/context";
import { signSharedAssetDownload } from "./media/issue";
import type { ReleasePictureOptions } from "./media/moderation";
import { loadNotedPictures } from "./notedPictures";
import { BookNeedsReviewError, checkBookForRelease, NotedPicturesNotSeenError } from "./releaseGate";
import { shareGate } from "./shareGate";
import { loadViewSummaries, noViews, recordShareView, type ShareViewSummary, type ShareVisit } from "./shareLinkViews";
import { originalArtDrawings, shownPictures } from "./shownPictures";
import { hashSecret, newSecret } from "./waitlist/tokens";
import { shownTitle } from "./shownTitle";

// Private family share links (SS-103; product plan §5 Digital, Legal Workplan
// §1 and Q3; docs/share-links.md). A link shows one approved book, view-only,
// to whoever holds it, for `retentionPeriods.shareLinkDays`.
//
// - Creating one is `book.createShareLink`: the family's parent with the
//   grown-up PIN, VPC and the separate `share_links` consent. The book must
//   pass the public release check (releaseGate.ts), and the parent must have
//   been shown every picture moderation noted (SS-205), as at approval.
// - The link's secret is 32 random bytes, returned once. Only its SHA-256 is
//   stored. Never log a secret or a link.
// - Opening one needs no account. `openShareLink` turns a secret that matches
//   a stored hash into a `visitor` actor, which the policy confines to
//   `book.viewShared` on that one link. `readSharedBook` then builds the
//   shared copy from the book, re-checking the gate before and after.
// - The shared copy is made of what the book's pages show and its credits,
//   with personal details masked. It holds no IDs, no author photo, no cover
//   words and nothing about who is in the family.
// - Every view is recorded (SS-105, shareLinkViews.ts) before it is shown:
//   the minute, the kind of device and the browser family, never who.
// - It ends when it runs out, when the parent turns it off, when a consent is
//   withdrawn (trigger, migration 0039), when the book changes or is held,
//   and when the book or the account is deleted (cascade).

/** Most links to one book that work at the same time. */
export const maxShareLinksPerBook = 10;

/** Where a link points: `/share/<secret>`. */
export const sharePath = (secret: string): string => `/share/${secret}`;

const secretPattern = /^[A-Za-z0-9_-]{43}$/;

/** The book can't be shared now: not approved, changed meanwhile, or held. Safe to show; never says which. */
export class ShareLinkUnavailableError extends Error {
  override readonly name = "ShareLinkUnavailableError";
}

/** The book already has `maxShareLinksPerBook` links. */
export class ShareLinkLimitError extends Error {
  override readonly name = "ShareLinkLimitError";
}

export interface ShareLinkInput extends ReleasePictureOptions {
  /**
   * The parent ticked that the book has no characters, logos or artwork from
   * TV, films, games, books or brands (interim legal positions, SS-111).
   */
  readonly ownWorkAttested: boolean;
  /** The noted pictures (SS-205, `listNotedPictures`) the screen showed, by asset ID. Any other one refuses the link. */
  readonly seenNotedPictures?: readonly string[];
}

export interface NewShareLink {
  readonly id: string;
  /** `/share/<secret>`. The only time the secret exists outside the link: show it once, never log or store it. */
  readonly path: string;
  readonly expiresAt: Date;
}

/** Links that haven't been turned off or run out. */
function liveLinks(nowMs: number, scope: SQL): SQL {
  return and(scope, isNull(shareLink.revokedAt), gt(shareLink.expiresAt, new Date(nowMs))) as SQL;
}

/** The family's parent, after `authorize` allowed a parent-only action. */
function parentOf(ctx: AccessContext): { readonly familyId: string; readonly parentUserId: string } {
  if (ctx.actor.kind !== "parent") throw new Error("A share-link action allowed a non-parent");
  return { familyId: ctx.actor.familyId, parentUserId: ctx.actor.parentUserId };
}

/**
 * Make a share link to an approved book (`book.createShareLink`). Runs the
 * public release check, then writes the link and its audit row
 * (`share_link.created`: IDs, the revision and the expiry) in one batch whose
 * SQL checks everything again: the book, both consents and the limit.
 *
 * Throws AccessDeniedError, InvalidInputError("ownWorkAttested"),
 * ShareLinkUnavailableError, BookNeedsReviewError, NotedPicturesNotSeenError
 * or ShareLinkLimitError.
 */
export async function createShareLink(ctx: AccessContext, bookId: string, input: ShareLinkInput, nowMs: number = Date.now()): Promise<NewShareLink> {
  await authorize(ctx, "book.createShareLink", await loadBookResource(ctx.db, bookId), { type: "book", id: bookId });
  const { familyId, parentUserId } = parentOf(ctx);
  if (input.ownWorkAttested !== true) throw new InvalidInputError("ownWorkAttested");

  // Read before anything is checked, so an edit during the checks makes the write miss.
  const [before] = await ctx.db
    .select({ status: book.status, revision: book.contentRevision, originalArt: book.originalArtSpread })
    .from(book)
    .where(eq(book.id, bookId));
  if (!before || (before.status !== "approved" && before.status !== "printed")) throw new ShareLinkUnavailableError();
  const check = await checkBookForRelease(ctx, bookId, "book.createShareLink", input);
  if (!check.cleared) throw new BookNeedsReviewError(check);
  const seen = new Set(input.seenNotedPictures);
  const noted = await loadNotedPictures(ctx.db, bookId, { originalArt: before.originalArt });
  if (noted.some((picture) => !seen.has(picture.assetId))) throw new NotedPicturesNotSeenError();

  const id = crypto.randomUUID();
  const secret = newSecret();
  const tokenHash = await hashSecret(secret);
  const expiresAt = nowMs + daysToMs(retentionPeriods.shareLinkDays);
  const metadata = { bookId, contentRevision: before.revision, expiresAt, ownWorkAttested: true };
  // insert().select() lists every column in schema order.
  await ctx.db.batch([
    ctx.db.insert(shareLink).select(sql`
      SELECT ${id}, ${familyId}, ${bookId}, ${tokenHash}, ${before.revision}, ${nowMs}, ${expiresAt}, NULL
      WHERE ${shareGate(bookId, before.revision, input)}
        AND ${isGranted(familyId, "vpc")} AND ${isGranted(familyId, "share_links")}
        AND (SELECT count(*) FROM share_link WHERE book_id = ${bookId} AND revoked_at IS NULL AND expires_at > ${nowMs}) < ${maxShareLinksPerBook}`),
    ctx.db.insert(auditLog).select(sql`
      SELECT ${crypto.randomUUID()}, ${nowMs}, ${familyId}, 'parent', ${parentUserId}, 'share_link.created', 'share_link', ${id}, ${JSON.stringify(metadata)}
      WHERE EXISTS (SELECT 1 FROM share_link WHERE id = ${id})`),
  ]);
  const [made] = await ctx.db.select({ id: shareLink.id }).from(shareLink).where(eq(shareLink.id, id));
  if (made) return { id, path: sharePath(secret), expiresAt: new Date(expiresAt) };

  const live = await ctx.db.select({ id: shareLink.id }).from(shareLink).where(liveLinks(nowMs, eq(shareLink.bookId, bookId)));
  if (live.length >= maxShareLinksPerBook) throw new ShareLinkLimitError();
  throw new ShareLinkUnavailableError();
}

export interface ShareLinkView extends ShareViewSummary {
  readonly id: string;
  readonly createdAt: Date;
  readonly expiresAt: Date;
  /** False when the book changed since, isn't approved or is held: the link then shows nothing. */
  readonly working: boolean;
}

/** One of the family's links, for the dashboard: also which book it shows. */
export interface FamilyShareLinkView extends ShareLinkView {
  readonly bookId: string;
  readonly bookTitle: string;
}

/** Links matching `where`, newest first, with their views. For callers that have authorized the read. */
async function loadLinks(db: Database, where: SQL): Promise<FamilyShareLinkView[]> {
  const rows = await db
    .select({
      id: shareLink.id,
      bookId: shareLink.bookId,
      bookTitle: shownTitle,
      createdAt: shareLink.createdAt,
      expiresAt: shareLink.expiresAt,
      working: sql<number>`${shareGate(sql`${shareLink.bookId}`, sql`${shareLink.contentRevision}`)}`,
    })
    .from(shareLink)
    .innerJoin(book, eq(book.id, shareLink.bookId))
    .where(where)
    .orderBy(desc(shareLink.createdAt), asc(shareLink.id));
  const views = await loadViewSummaries(db, where);
  return rows.map((row) => ({ ...row, working: Boolean(row.working), ...(views.get(row.id) ?? noViews) }));
}

/**
 * The book's links that haven't run out or been turned off, newest first,
 * with how often and when each was opened (`book.listShareLinks`). Never a
 * link's secret or hash.
 */
export async function listShareLinks(ctx: AccessContext, bookId: string, nowMs: number = Date.now()): Promise<ShareLinkView[]> {
  await authorize(ctx, "book.listShareLinks", await loadBookResource(ctx.db, bookId), { type: "book", id: bookId });
  const links = await loadLinks(ctx.db, liveLinks(nowMs, eq(shareLink.bookId, bookId)));
  return links.map(({ id, createdAt, expiresAt, working, views, automatedViews, recentViews }) => ({ id, createdAt, expiresAt, working, views, automatedViews, recentViews }));
}

/**
 * Every link of the family that hasn't run out or been turned off, newest
 * first, with its book and its views, for the parent's dashboard (SS-105,
 * `family.listShareLinks`: the family's parent, never a staff view).
 */
export async function listFamilyShareLinks(ctx: AccessContext, familyId: string, nowMs: number = Date.now()): Promise<FamilyShareLinkView[]> {
  const family = await loadFamilyScope(ctx.db, familyId);
  await authorize(ctx, "family.listShareLinks", { type: "family", family }, { type: "family", id: familyId });
  return loadLinks(ctx.db, liveLinks(nowMs, eq(shareLink.familyId, familyId)));
}

/**
 * Turn a link off now (`book.revokeShareLink`: the family's parent, with no
 * PIN and no consent needed). The next request for its page or pictures is
 * refused. Audited (`share_link.revoked`, IDs only). A link that is already
 * off changes nothing; one that isn't this book's is "not found".
 */
export async function revokeShareLink(ctx: AccessContext, bookId: string, shareLinkId: string, nowMs: number = Date.now()): Promise<void> {
  await authorize(ctx, "book.revokeShareLink", await loadBookResource(ctx.db, bookId), { type: "book", id: bookId });
  const { familyId, parentUserId } = parentOf(ctx);
  const mine = and(eq(shareLink.id, shareLinkId), eq(shareLink.bookId, bookId));
  const [link] = await ctx.db.select({ id: shareLink.id }).from(shareLink).where(mine);
  if (!link) throw new AccessDeniedError("not_found");
  await ctx.db.batch([
    ctx.db
      .update(shareLink)
      .set({ revokedAt: new Date(nowMs) })
      .where(and(mine, isNull(shareLink.revokedAt))),
    ctx.db.insert(auditLog).select(sql`
      SELECT ${crypto.randomUUID()}, ${nowMs}, ${familyId}, 'parent', ${parentUserId}, 'share_link.revoked', 'share_link', ${shareLinkId}, ${JSON.stringify({ bookId })}
      WHERE changes() > 0`),
  ]);
}

async function loadSharedBook(db: Database, where: SQL, nowMs: number): Promise<(SharedBookResource & { readonly revision: number; readonly expiresAt: Date }) | null> {
  const [row] = await db
    .select({
      id: shareLink.id,
      familyId: shareLink.familyId,
      bookId: shareLink.bookId,
      revision: shareLink.contentRevision,
      expiresAt: shareLink.expiresAt,
      revokedAt: shareLink.revokedAt,
    })
    .from(shareLink)
    .where(where);
  if (!row) return null;
  return {
    type: "sharedBook",
    family: await loadFamilyScope(db, row.familyId),
    bookId: row.bookId,
    shareLinkId: row.id,
    state: row.revokedAt !== null ? "revoked" : row.expiresAt.getTime() <= nowMs ? "expired" : "active",
    revision: row.revision,
    expiresAt: row.expiresAt,
  };
}

export interface OpenedShareLink {
  /** For `readSharedBook`. The policy lets it read this one shared copy and nothing else. */
  readonly actor: VisitorActor;
  /** For the family's feature flags only. Never send it to the browser. */
  readonly familyId: string;
}

/**
 * Who a share link's secret belongs to, or null when it matches no link, or
 * one that ran out, was turned off or lost its consent. There is no actor
 * before this, so, like the waitlist's links, holding the secret is what lets
 * the caller in: it is looked up by its SHA-256. The policy then decides
 * (`book.viewShared`). A refusal writes no audit row, so opening old or
 * made-up links can't fill the log.
 */
export async function openShareLink(db: Database, secret: unknown, nowMs: number = Date.now()): Promise<OpenedShareLink | null> {
  if (typeof secret !== "string" || !secretPattern.test(secret)) return null;
  const link = await loadSharedBook(db, eq(shareLink.tokenHash, await hashSecret(secret)), nowMs);
  if (link === null) return null;
  const actor: VisitorActor = { kind: "visitor", shareLinkId: link.shareLinkId };
  return decide(actor, "book.viewShared", link).allowed ? { actor, familyId: link.family.familyId } : null;
}

export interface SharedBookPage {
  readonly layout: LayoutId;
  /** The words the page shows, with personal details masked. Empty on a layout without words. */
  readonly text: string;
  /** A 5-minute URL that stops working with the link, or null for a page without a picture. */
  readonly pictureUrl: string | null;
  /** The picture is an AI version: label it. */
  readonly ai: boolean;
  /** AI made it from the page's words (SS-237), not from a drawing. */
  readonly aiMade: boolean;
}

/** The shared copy: what a visitor may see, and nothing else. No IDs, no family, no author photo. */
export interface SharedBookView {
  readonly title: string;
  /** "Story and art by Mia · polished with AI helpers": nicknames only. */
  readonly creditLine: string | null;
  readonly pages: readonly SharedBookPage[];
  /** The "Original art" spread (SS-131) when the parent chose it: the story page (1-based) and its first drawing. */
  readonly originalArt: readonly { readonly page: number; readonly pictureUrl: string | null }[];
  /** When the first picture URL runs out; null without pictures. */
  readonly picturesExpireAt: Date | null;
}

/**
 * The shared copy of the book, for the visitor `openShareLink` returned
 * (`book.viewShared`). Null when the book can't be shown now: it changed
 * since the link was made, isn't approved, is held, or (with
 * `picturesMustPass`) shows a picture moderation hasn't passed. Checked again
 * after the pages load, so a change in between shows nothing.
 *
 * `visit` is what the view log keeps (SS-105). The view is recorded before
 * the copy is returned, and a failure to record it throws: the book is never
 * shown without a record.
 */
export async function readSharedBook(ctx: AccessContext, media: MediaContext, visit: ShareVisit, options: ReleasePictureOptions = {}): Promise<SharedBookView | null> {
  const nowMs = clock(media);
  const shareLinkId = ctx.actor.kind === "visitor" ? ctx.actor.shareLinkId : null;
  const link = shareLinkId === null ? null : await loadSharedBook(ctx.db, eq(shareLink.id, shareLinkId), nowMs);
  await authorize(ctx, "book.viewShared", link, { type: "share_link", id: shareLinkId });
  if (link === null) throw new Error("authorize() lets a missing share link through");

  const { bookId } = link;
  const mayShow = async () => {
    const rows = await ctx.db
      .select({ title: shownTitle, originalArt: book.originalArtSpread })
      .from(book)
      .innerJoin(shareLink, eq(shareLink.bookId, book.id))
      .where(and(eq(shareLink.id, link.shareLinkId), isNull(shareLink.revokedAt), shareGate(bookId, link.revision, options)));
    return rows[0] ?? null;
  };
  const shared = await mayShow();
  if (shared === null) return null;

  const [pages, credits, files] = await Promise.all([
    ctx.db
      .select({ id: page.id, layout: page.layout, text: page.text, drawingAssetId: page.drawingAssetId, drawingKey: asset.r2Key, drawingType: asset.contentType })
      .from(page)
      .leftJoin(asset, eq(asset.id, page.drawingAssetId))
      .where(eq(page.bookId, bookId))
      .orderBy(asc(page.position)),
    loadBookCredits(ctx.db, bookId),
    ctx.db.select({ id: asset.id, key: asset.r2Key }).from(asset).where(and(eq(asset.bookId, bookId), eq(asset.status, "ready"))),
  ]);
  const idByKey = new Map(files.map((file) => [file.key, file.id]));
  const expiries: Date[] = [];
  const urlFor = async (key: string): Promise<string | null> => {
    const assetId = idByKey.get(key);
    if (assetId === undefined) return null;
    const signed = await signSharedAssetDownload(media, link.shareLinkId, assetId, key);
    expiries.push(signed.expiresAt);
    return signed.url;
  };

  const shown = await shownPictures(ctx.db, pages);
  const view: Omit<SharedBookView, "picturesExpireAt"> = {
    title: maskPersonalInfo(shared.title),
    creditLine: credits.line === null ? null : maskPersonalInfo(credits.line),
    pages: await Promise.all(
      pages.map(async (p, i): Promise<SharedBookPage> => {
        // Only what the layout shows leaves the family: a words-only page keeps
        // a picture it doesn't show, and an all-picture page may keep words.
        const picture = layoutHasPicture(p.layout) ? (shown[i] ?? null) : null;
        return {
          layout: p.layout,
          text: layoutHasText(p.layout) ? maskPersonalInfo(p.text) : "",
          pictureUrl: picture === null ? null : await urlFor(picture.key),
          ai: picture?.ai ?? false,
          aiMade: picture?.aiMade ?? false,
        };
      }),
    ),
    originalArt: shared.originalArt
      ? await Promise.all(originalArtDrawings(pages, shown).map(async (o) => ({ page: o.page, pictureUrl: await urlFor(o.key) })))
      : [],
  };
  // Before the last check: a link turned off meanwhile records nothing and shows nothing.
  await recordShareView(ctx.db, link.shareLinkId, visit, nowMs);
  // Every URL is signed for the same few minutes from the same clock.
  return (await mayShow()) === null ? null : { ...view, picturesExpireAt: expiries[0] ?? null };
}

/** Rows per DELETE: D1 binds at most 100 parameters per statement. */
const purgeChunk = 50;
/** Most chunks one run works through. The rest wait for the next hour. */
const maxPurgeChunks = 50;

const familyNotHeld = sql`NOT EXISTS (SELECT 1 FROM family f WHERE f.id = ${shareLink.familyId} AND f.legal_hold)`;

/** Links that can never work again: run out, turned off, or of an older version of the book. */
function dueAt(now: Date): SQL {
  return or(
    lte(shareLink.expiresAt, now),
    isNotNull(shareLink.revokedAt),
    sql`NOT EXISTS (SELECT 1 FROM book sb WHERE sb.id = ${shareLink.bookId} AND sb.content_revision = ${shareLink.contentRevision})`,
  ) as SQL;
}

export interface ShareLinkPurgeResult {
  readonly deleted: number;
  /** Due but kept: the family is on legal hold. The link itself no longer works. */
  readonly held: number;
}

/**
 * The hourly clean-up of share links (SS-103, retention schedule row
 * `share_links`): deletes the record of every link that can't work any more,
 * and with it the link's view log (cascade, SS-105).
 * The retention job only (`retention.purgeShareLinks`). Skips families on
 * legal hold. Throws on a D1 failure, so the run fails and alerts.
 */
export async function purgeShareLinks(ctx: AccessContext, now: Date = new Date()): Promise<ShareLinkPurgeResult> {
  await authorize(ctx, "retention.purgeShareLinks", { type: "database" }, { type: "share_link", id: null });
  let deleted = 0;
  for (let i = 0; i < maxPurgeChunks; i++) {
    const rows = await ctx.db
      .select({ id: shareLink.id })
      .from(shareLink)
      .where(and(dueAt(now), familyNotHeld))
      .limit(purgeChunk);
    if (rows.length === 0) break;
    const ids = rows.map((row) => row.id);
    await ctx.db.delete(shareLink).where(and(inArray(shareLink.id, ids), familyNotHeld));
    deleted += rows.length;
  }
  const [held] = await ctx.db
    .select({ n: sql<number>`count(*)` })
    .from(shareLink)
    .where(and(dueAt(now), sql`NOT ${familyNotHeld}`));
  return { deleted, held: Number(held?.n ?? 0) };
}
