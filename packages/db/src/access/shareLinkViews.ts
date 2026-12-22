import { and, desc, eq, inArray, ne, sql, type SQL } from "drizzle-orm";
import { shareLink, shareLinkView } from "../schema";
import { shareViewBrowsers, shareViewDevices } from "../schema/enums";
import type { Database } from "./db";
import { InvalidInputError } from "./errors";

// The view log of family share links (SS-105, docs/share-links.md). Internal:
// shareLinks.ts and childData.ts call these after authorize().
//
// It says when a link was opened and on what kind of device, never by whom.
// It counts opens, not people: telling visitors apart would mean
// fingerprinting them. Views in the same minute from the same kind of device
// share a row and a counter, so one visitor reloading makes the count bigger
// but can neither fill the log nor push another view out of it.

export type ShareViewDevice = (typeof shareViewDevices)[number];
export type ShareViewBrowser = (typeof shareViewBrowsers)[number];

/** What the log keeps about a request. The web app works it out (lib/share/visit.ts); the user agent itself stays there. */
export interface ShareVisit {
  readonly device: ShareViewDevice;
  readonly browser: ShareViewBrowser;
  /** The open page asking for fresh picture URLs, not someone opening the link. The browser says so, so it isn't trusted alone. */
  readonly refresh: boolean;
}

export interface ShareViewEntry {
  /** To the minute. */
  readonly viewedAt: Date;
  readonly device: ShareViewDevice;
  readonly browser: ShareViewBrowser;
  readonly views: number;
}

export interface ShareViewSummary {
  /** Times the link was opened, apart from `automatedViews`. */
  readonly views: number;
  /** Opens by a bot or a chat app making a link preview. */
  readonly automatedViews: number;
  /** The latest opens, newest first, without the automated ones. */
  readonly recentViews: readonly ShareViewEntry[];
}

export const noViews: ShareViewSummary = { views: 0, automatedViews: 0, recentViews: [] };

/** Most entries in `recentViews`. */
export const maxRecentShareViews = 5;

const minuteMs = 60_000;
const hourMs = 60 * minuteMs;
/** A refresh counts as a view unless the same kind of device opened the link this recently. */
const refreshWindowMs = 24 * hourMs;
/** Past this many rows, a link's views are kept to the hour, so a flood can't fill the log and still loses no view. */
export const maxMinuteRowsPerLink = 2_000;

/**
 * Record one view of a link that isn't turned off. A page left open reloads
 * itself every few minutes for new picture URLs; those reloads aren't views.
 * But a request could claim to be one, so it is skipped only when the same
 * kind of device opened this link in the last day: no one can read the book
 * without the link showing a view.
 */
export async function recordShareView(db: Database, shareLinkId: string, visit: ShareVisit, nowMs: number): Promise<void> {
  const { device, browser, refresh } = visit;
  if (!shareViewDevices.includes(device)) throw new InvalidInputError("device");
  if (!shareViewBrowsers.includes(browser)) throw new InvalidInputError("browser");
  const [stored] = await db.select({ rows: sql<number>`count(*)` }).from(shareLinkView).where(eq(shareLinkView.shareLinkId, shareLinkId));
  const step = Number(stored?.rows ?? 0) < maxMinuteRowsPerLink ? minuteMs : hourMs;
  const viewedAt = Math.floor(nowMs / step) * step;
  const alreadyOpen = sql`EXISTS (SELECT 1 FROM share_link_view v WHERE v.share_link_id = ${shareLinkId}
    AND v.device = ${device} AND v.browser = ${browser} AND v.viewed_at > ${nowMs - refreshWindowMs})`;
  // insert().select() lists every column in schema order.
  await db
    .insert(shareLinkView)
    .select(sql`
      SELECT ${shareLinkId}, ${viewedAt}, ${device}, ${browser}, 1
      WHERE EXISTS (SELECT 1 FROM share_link sl WHERE sl.id = ${shareLinkId} AND sl.revoked_at IS NULL)
        ${refresh ? sql`AND NOT ${alreadyOpen}` : sql``}`)
    .onConflictDoUpdate({
      target: [shareLinkView.shareLinkId, shareLinkView.viewedAt, shareLinkView.device, shareLinkView.browser],
      set: { views: sql`${shareLinkView.views} + 1` },
    });
}

/** The views of every link matching `links` (a condition on `share_link`), by link ID. A link nobody opened is missing. */
export async function loadViewSummaries(db: Database, links: SQL): Promise<Map<string, ShareViewSummary>> {
  const ofLinks = inArray(shareLinkView.shareLinkId, db.select({ id: shareLink.id }).from(shareLink).where(links));
  const totals = await db
    .select({
      id: shareLinkView.shareLinkId,
      views: sql<number>`sum(CASE WHEN ${shareLinkView.device} = 'automated' THEN 0 ELSE ${shareLinkView.views} END)`,
      automatedViews: sql<number>`sum(CASE WHEN ${shareLinkView.device} = 'automated' THEN ${shareLinkView.views} ELSE 0 END)`,
    })
    .from(shareLinkView)
    .where(ofLinks)
    .groupBy(shareLinkView.shareLinkId);
  const ranked = db
    .select({
      id: shareLinkView.shareLinkId,
      viewedAt: shareLinkView.viewedAt,
      device: shareLinkView.device,
      browser: shareLinkView.browser,
      views: shareLinkView.views,
      place: sql<number>`row_number() OVER (PARTITION BY ${shareLinkView.shareLinkId} ORDER BY ${shareLinkView.viewedAt} DESC, ${shareLinkView.device}, ${shareLinkView.browser})`.as("place"),
    })
    .from(shareLinkView)
    .where(and(ofLinks, ne(shareLinkView.device, "automated")))
    .as("ranked");
  const recent = await db
    .select()
    .from(ranked)
    .where(sql`${ranked.place} <= ${maxRecentShareViews}`)
    .orderBy(sql`${ranked.place}`);
  return new Map(
    totals.map((t) => [
      t.id,
      {
        views: Number(t.views),
        automatedViews: Number(t.automatedViews),
        recentViews: recent.filter((r) => r.id === t.id).map(({ viewedAt, device, browser, views }) => ({ viewedAt, device, browser, views })),
      },
    ]),
  );
}

/** Every entry of one link's view log, newest first: the parent's download. */
export async function loadViewLog(db: Database, shareLinkId: string): Promise<ShareViewEntry[]> {
  return db
    .select({ viewedAt: shareLinkView.viewedAt, device: shareLinkView.device, browser: shareLinkView.browser, views: shareLinkView.views })
    .from(shareLinkView)
    .where(eq(shareLinkView.shareLinkId, shareLinkId))
    .orderBy(desc(shareLinkView.viewedAt), shareLinkView.device, shareLinkView.browser);
}
