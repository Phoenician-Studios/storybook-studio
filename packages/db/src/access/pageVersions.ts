import { can, retentionPeriods, type Actor, type PageResource } from "@storybook-studio/policy";
import { and, desc, eq, isNotNull, sql, type AnyColumn, type SQL } from "drizzle-orm";
import { z } from "zod";
import { aiVersion, book, page, pageLayouts, pageVersion, pageVersionReasons } from "../schema";
import { authorize } from "./authorize";
import type { AccessContext } from "./context";
import type { Database } from "./db";
import { InvalidInputError } from "./errors";
import { loadPageResource } from "./loaders";
import { authorizeFlagging, checkFor, flagStatements, scanStoryText, type StoryTextCheck } from "./storyText";

// Page version history (SS-76, product plan §4 "Version history": restore any
// page, so mistakes are never lost). A version is the page's words, layout
// and drawing as they were, saved in the same batch as the change that
// replaces them:
//
// - On a meaningful edit (`edit`): the first save of an editing session (the
//   page's last version is older than `pageVersionEditMinutes`), or a save
//   that removes most of the page's words, whatever the time.
// - Right before an AI change (`before_ai`): an AI version put in the book, or
//   a new version of the page's words put in place of them (SS-238).
// - Right before a restore (`before_restore`), so going back can be undone.
//
// A save that finds the page already saved as it is moves that version's time
// instead of adding a copy. An empty page isn't saved. The earlier drawing is
// the page's own asset, kept (not copied) while a version holds it; the
// `page-versions` retention rule deletes versions by age and count, with the
// drawings no page or other version still uses. Restoring puts the words,
// layout and the child's own drawing back; an AI picture is never restored
// (Magic Polish versions are offered again, never pre-selected).

export type PageVersionReason = (typeof pageVersionReasons)[number];

export interface PageVersionView {
  readonly id: string;
  readonly reason: PageVersionReason;
  /** When the page last looked like this. */
  readonly savedAt: Date;
  readonly text: string;
  readonly layout: (typeof pageLayouts)[number];
  /** The drawing then: read it through `issueAssetDownloadUrl`. Null when the page had none. */
  readonly drawingAssetId: string | null;
  /** The actor may put this version back (`restorePageVersion` would be allowed). */
  readonly canRestore: boolean;
}

export interface PageVersions {
  readonly pageId: string;
  /** Newest first, at most `pageVersionsPerPage`. */
  readonly versions: readonly PageVersionView[];
}

const editWindowMs = retentionPeriods.pageVersionEditMinutes * 60_000;

/** Characters SQLite's trim() should strip to decide a page has no words. */
const blank = sql`char(32, 9, 10, 13)`;

/**
 * SQL on `p` (the page): the page as it is now matches version `v`, with the
 * same AI label on its words (SS-248). A page is marked `page` just before a
 * page draft's words are saved on it (`recordDraftKept`). Until then a
 * version saved since the page's words last changed holds those same words: a
 * match, whatever the label.
 */
const sameAsPage = sql`v.text = p.text AND v.layout = p.layout AND v.drawing_asset_id IS p.drawing_asset_id
  AND (v.words_draft IS p.words_draft
    OR (p.words_draft IS 'page' AND v.saved_at >= COALESCE(p.text_updated_at, 0)))`;

export interface SnapshotOptions {
  readonly reason: PageVersionReason;
  /** SQL on `p`: the change will actually alter the page. */
  readonly changes: SQL;
  /** Save whatever the time since the last version (an AI change, a restore). */
  readonly always?: boolean;
  /** SQL on `p`: the change throws most of the page away (saved whatever the time). */
  readonly bigLoss?: SQL;
}

/**
 * The statements that save the page as it is now as a version, for the start
 * of the batch that changes it (they must see the page before the change).
 * Internal: callers authorize the change first. The first moves the time of a
 * version that already matches the page; the second inserts a new one when
 * none does. Both re-check in SQL when the batch runs.
 */
export function pageSnapshotStatements(db: Database, pageId: string, options: SnapshotOptions, now: number = Date.now()) {
  const due = options.always
    ? sql`1`
    : sql`(NOT EXISTS (SELECT 1 FROM page_version r WHERE r.page_id = p.id AND r.saved_at > ${now - editWindowMs}) OR ${options.bigLoss ?? sql`0`})`;
  const worthKeeping = sql`(trim(p.text, ${blank}) <> '' OR p.drawing_asset_id IS NOT NULL)`;
  const when = sql`p.id = ${pageId} AND ${options.changes} AND ${worthKeeping} AND ${due}`;
  const touch = db
    .update(pageVersion)
    .set({ savedAt: new Date(now), reason: options.reason })
    .where(
      sql`${pageVersion.id} = (SELECT v.id FROM page_version v JOIN page p ON p.id = v.page_id
        WHERE v.page_id = ${pageId} AND ${sameAsPage} AND ${when} ORDER BY v.saved_at DESC LIMIT 1)`,
    );
  // insert().select() lists every column in schema order (schema/book.ts).
  const insert = db.insert(pageVersion).select(sql`
    SELECT ${crypto.randomUUID()}, b.family_id, p.book_id, p.id, ${options.reason}, p.text, p.layout, p.drawing_asset_id,
      p.writer_contributor_id, p.illustrator_contributor_id, ${now}, p.words_draft
    FROM page p JOIN book b ON b.id = p.book_id
    WHERE ${when} AND NOT EXISTS (SELECT 1 FROM page_version v WHERE v.page_id = p.id AND ${sameAsPage})`);
  return [touch, insert] as const;
}

/** SQL on `p`: saving `text` would remove most of the page's words. */
export function removesMostWords(text: string): SQL {
  return sql`(length(p.text) >= 20 AND ${text.trim().length} * 2 < length(trim(p.text, ${blank})))`;
}

/** SQL: an AI version of the page is in the book (chosen). */
function aiPictureShown(pageId: string): SQL {
  return sql`EXISTS (SELECT 1 FROM ai_version a WHERE a.page_id = ${pageId} AND a.chosen_at IS NOT NULL)`;
}

interface Differences {
  /** The words, or only their AI label (SS-248). */
  readonly words: boolean;
  readonly layout: boolean;
  readonly picture: boolean;
}

/** What restoring would change, and the actions each part needs (SS-87 roles). */
function neededActions(d: Differences) {
  const actions: ("page.write" | "page.illustrate" | "page.update")[] = [];
  if (d.words) actions.push("page.write");
  if (d.picture) actions.push("page.illustrate");
  if (d.layout) actions.push("page.update");
  return actions;
}

function mayRestore(actor: Actor, resource: PageResource, d: Differences): boolean {
  const actions = neededActions(d);
  return actions.length > 0 && actions.every((action) => can(actor, action, resource));
}

const idSchema = z.string().min(1).max(64);

/**
 * A page's saved versions, newest first (SS-76). Reading them is `page.read`:
 * whoever may read the page may see how it looked. Each says whether the
 * actor may put it back, from the same rules `restorePageVersion` checks.
 */
export async function listPageVersions(ctx: AccessContext, pageId: string): Promise<PageVersions> {
  const resource = await loadPageResource(ctx.db, pageId);
  await authorize(ctx, "page.read", resource, { type: "page", id: pageId });
  if (resource === null) throw new Error("authorize() lets a missing page through");

  const [current] = await ctx.db
    .select({ text: page.text, wordsDraft: page.wordsDraft, layout: page.layout, drawing: page.drawingAssetId, aiShown: sql<number>`${aiPictureShown(pageId)}` })
    .from(page)
    .where(eq(page.id, pageId));
  if (!current) throw new Error("Page disappeared after authorization");
  const rows = await ctx.db
    .select({
      id: pageVersion.id,
      reason: pageVersion.reason,
      savedAt: pageVersion.savedAt,
      text: pageVersion.text,
      layout: pageVersion.layout,
      drawingAssetId: pageVersion.drawingAssetId,
      wordsDraft: pageVersion.wordsDraft,
    })
    .from(pageVersion)
    .where(eq(pageVersion.pageId, pageId))
    .orderBy(desc(pageVersion.savedAt), desc(pageVersion.id))
    .limit(retentionPeriods.pageVersionsPerPage);
  return {
    pageId,
    versions: rows.map(({ wordsDraft, ...row }) => ({
      ...row,
      canRestore: mayRestore(ctx.actor, resource, {
        words: row.text !== current.text || wordsDraft !== current.wordsDraft,
        layout: row.layout !== current.layout,
        picture: row.drawingAssetId !== current.drawing || Boolean(current.aiShown),
      }),
    })),
  };
}

/**
 * Save the page as it is now, whatever the time since its last version, right
 * before an AI version of its words takes their place (SS-238). The ordinary
 * save that follows only keeps the old words at the start of an editing
 * session or when most of them go. Allowed as that save is (`page.write`).
 * A page with no words or drawing has nothing to keep.
 */
export async function keepPageVersion(ctx: AccessContext, pageId: string): Promise<void> {
  await authorize(ctx, "page.write", await loadPageResource(ctx.db, pageId), { type: "page", id: pageId });
  await ctx.db.batch(pageSnapshotStatements(ctx.db, pageId, { reason: "before_ai", changes: sql`1`, always: true }));
}

/** The page after a restore, with what the story-text filter found (SS-106). */
export interface RestoredPage {
  readonly pageId: string;
  readonly text: string;
  readonly layout: (typeof pageLayouts)[number];
  readonly drawingAssetId: string | null;
  readonly textCheck: StoryTextCheck;
}

/**
 * Put a saved version back on its page (SS-76): its words, layout and the
 * child's own drawing. Authorized per part that would change, with the same
 * actions as editing it: `page.write` for the words, `page.illustrate` for the
 * picture (also when an AI picture is shown, since restoring takes it out of
 * the book), `page.update` for the layout. All or nothing.
 *
 * One batch: the page as it is now is saved first (`before_restore`, so this
 * can be undone), then the page is updated only if it is still exactly what
 * was checked. Nothing is deleted. The words are scanned by the story-text
 * filter, as any save. A part whose credit is gone keeps the current one.
 * The SS-96 triggers bump the book's content revision and send an approved
 * book back to review.
 */
export async function restorePageVersion(ctx: AccessContext, pageId: string, versionId: string): Promise<RestoredPage> {
  const resource = await loadPageResource(ctx.db, pageId);
  await authorize(ctx, "page.read", resource, { type: "page", id: pageId });
  if (resource === null) throw new Error("authorize() lets a missing page through");
  const id = idSchema.safeParse(versionId);
  if (!id.success) throw new InvalidInputError("versionId");

  const [version] = await ctx.db
    .select({
      text: pageVersion.text,
      layout: pageVersion.layout,
      drawing: pageVersion.drawingAssetId,
      wordsDraft: pageVersion.wordsDraft,
      writer: pageVersion.writerContributorId,
      illustrator: pageVersion.illustratorContributorId,
    })
    .from(pageVersion)
    .where(and(eq(pageVersion.id, id.data), eq(pageVersion.pageId, pageId)));
  if (!version) throw new InvalidInputError("versionId");
  const [current] = await ctx.db
    .select({ text: page.text, wordsDraft: page.wordsDraft, layout: page.layout, drawing: page.drawingAssetId, aiShown: sql<number>`${aiPictureShown(pageId)}` })
    .from(page)
    .where(eq(page.id, pageId));
  if (!current) throw new Error("Page disappeared after authorization");

  const differences: Differences = {
    words: version.text !== current.text || version.wordsDraft !== current.wordsDraft,
    layout: version.layout !== current.layout,
    picture: version.drawing !== current.drawing || Boolean(current.aiShown),
  };
  const actions = neededActions(differences);
  if (actions.length === 0) throw new InvalidInputError("nothing_to_restore");
  for (const action of actions) await authorize(ctx, action, resource, { type: "page", id: pageId });
  const bookId = resource.book.bookId;
  if (differences.words) await authorizeFlagging(ctx, resource.book, bookId);

  const now = new Date();
  const found = differences.words ? scanStoryText(version.text) : new Set<never>();
  const target = { familyId: resource.book.family.familyId, bookId, pageId, field: "page_text" } as const;
  // Only if the page is still what was checked: a racing save wins, and this one is refused.
  const unchanged = sql`${page.text} = ${current.text} AND ${page.wordsDraft} IS ${current.wordsDraft} AND ${page.layout} = ${current.layout} AND ${page.drawingAssetId} IS ${current.drawing}`;
  const credit = (column: AnyColumn, saved: string | null): SQL =>
    saved === null ? sql`${column}` : sql`COALESCE((SELECT c.id FROM contributor c WHERE c.id = ${saved} AND c.book_id = ${bookId}), ${column})`;

  const [, , rows] = await ctx.db.batch([
    ...pageSnapshotStatements(ctx.db, pageId, { reason: "before_restore", changes: sql`1`, always: true }, now.getTime()),
    ctx.db
      .update(page)
      .set({
        text: version.text,
        textUpdatedAt: differences.words ? now : sql`${page.textUpdatedAt}`,
        // The AI label and credit go with the words (SS-248).
        ...(differences.words ? { wordsDraft: version.wordsDraft } : {}),
        layout: version.layout,
        drawingAssetId: version.drawing,
        writerContributorId: differences.words ? credit(page.writerContributorId, version.writer) : sql`${page.writerContributorId}`,
        illustratorContributorId: differences.picture ? credit(page.illustratorContributorId, version.illustrator) : sql`${page.illustratorContributorId}`,
        updatedAt: now,
      })
      .where(and(eq(page.id, pageId), unchanged))
      .returning({ pageId: page.id, text: page.text, layout: page.layout, drawingAssetId: page.drawingAssetId }),
    // The child's own drawing is the picture now: no AI version stays in the book (SS-86).
    ...(differences.picture
      ? [
          ctx.db
            .update(aiVersion)
            .set({ chosenAt: null, idleSince: now })
            .where(and(eq(aiVersion.pageId, pageId), isNotNull(aiVersion.chosenAt), sql`EXISTS (SELECT 1 FROM page WHERE id = ${pageId} AND drawing_asset_id IS ${version.drawing} AND text = ${version.text} AND layout = ${version.layout})`)),
        ]
      : []),
    ctx.db.update(book).set({ lastEditedAt: now }).where(eq(book.id, bookId)),
    ...(differences.words ? flagStatements(ctx.db, target, found, now, { kind: "stored", text: version.text }) : []),
  ]);
  const [row] = rows;
  if (!row) throw new InvalidInputError("page_changed");
  return { ...row, textCheck: checkFor(found) };
}
