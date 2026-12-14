import { and, asc, desc, eq, sql, type SQL } from "drizzle-orm";
import { asset, assetKinds, assetStatuses, auditLog, book, bookModes, bookStatuses, childProfile, page } from "../schema";
import { authorize } from "./authorize";
import type { AccessContext } from "./context";
import { AccessDeniedError } from "./errors";
import { loadFamilyScope } from "./loaders";
import type { MediaBucket } from "./media/context";
import { purgeQueuedMedia, queueAssetMedia } from "./media/purge";
import type { ChildProfileView } from "./childProfiles";

// The parent privacy dashboard (SS-66): everything the service holds about
// each child, and deleting a child's profile with everything linked to it.
// COPPA §312.6 gives the parent the right to review their child's
// information and to have it deleted. Both stay open after consent is
// withdrawn. See docs/privacy-dashboard.md.

/** A book the child works on, as the dashboard lists it. */
export interface ChildBookView {
  readonly id: string;
  readonly title: string;
  readonly mode: (typeof bookModes)[number];
  readonly status: (typeof bookStatuses)[number];
  readonly lastEditedAt: Date;
  /** Pages the child is credited on (writer or illustrator). */
  readonly pagesByChild: number;
  /** True when the child is the book's only contributor, so deleting the child deletes the book. */
  readonly onlyThisChild: boolean;
}

/** A file the child made (a drawing, an upload...). Metadata only; the file itself stays in R2. */
export interface ChildUploadView {
  readonly id: string;
  readonly kind: (typeof assetKinds)[number];
  readonly status: (typeof assetStatuses)[number];
  readonly createdAt: Date;
  readonly byteSize: number | null;
}

/**
 * One entry of the per-book AI-use log (CLAUDE.md: feature, page, model,
 * time; never content). The log itself comes with the AI tickets (SS-82);
 * until then the section is empty and `built` is false.
 */
export interface AiUseEntry {
  readonly bookId: string;
  readonly pageId: string | null;
  readonly feature: string;
  readonly model: string;
  readonly occurredAt: Date;
}

/**
 * A section of a child's data that a later ticket fills in. `built: false`
 * means the feature that would hold this data doesn't exist yet, so nothing
 * of this kind is stored; the dashboard says so instead of an empty list.
 */
export interface PlannedSection<T> {
  readonly built: boolean;
  readonly entries: readonly T[];
}

export interface ChildDataView {
  readonly profile: ChildProfileView;
  readonly books: readonly ChildBookView[];
  readonly uploads: readonly ChildUploadView[];
  readonly aiUse: PlannedSection<AiUseEntry>;
}

export interface ChildDataOverview {
  readonly children: readonly ChildDataView[];
}

/** The child's contributor rows. */
function contributorIdsOf(childProfileId: string): SQL {
  return sql`(SELECT id FROM contributor WHERE child_profile_id = ${childProfileId})`;
}

/** Books of the family where this child is the only contributor. */
function childOnlyBooks(familyId: string, childProfileId: string): SQL {
  return sql`(SELECT b.id FROM book b WHERE b.family_id = ${familyId}
    AND EXISTS (SELECT 1 FROM contributor c WHERE c.book_id = b.id AND c.child_profile_id = ${childProfileId})
    AND NOT EXISTS (SELECT 1 FROM contributor c WHERE c.book_id = b.id AND (c.child_profile_id IS NULL OR c.child_profile_id <> ${childProfileId})))`;
}

/** Pages of the family's books credited to this child, as writer or illustrator. */
function childPages(familyId: string, childProfileId: string): SQL {
  const mine = contributorIdsOf(childProfileId);
  return sql`(SELECT p.id FROM page p JOIN book b ON b.id = p.book_id WHERE b.family_id = ${familyId}
    AND (p.writer_contributor_id IN ${mine} OR p.illustrator_contributor_id IN ${mine}))`;
}

/** Assets that go with the child: what they made, the files on their pages, and everything in books only they worked on. */
function childAssets(familyId: string, childProfileId: string): SQL {
  const pages = childPages(familyId, childProfileId);
  return sql`asset.family_id = ${familyId} AND (
    asset.created_by_child_profile_id = ${childProfileId}
    OR asset.book_id IN ${childOnlyBooks(familyId, childProfileId)}
    OR asset.id IN (SELECT drawing_asset_id FROM page WHERE id IN ${pages} AND drawing_asset_id IS NOT NULL)
    OR asset.id IN (SELECT narration_asset_id FROM page WHERE id IN ${pages} AND narration_asset_id IS NOT NULL))`;
}

async function childView(ctx: AccessContext, profile: ChildProfileView): Promise<ChildDataView> {
  const { familyId, id } = profile;
  const mine = contributorIdsOf(id);
  const onlyMine = childOnlyBooks(familyId, id);
  const books = await ctx.db
    .select({
      id: book.id,
      title: book.title,
      mode: book.mode,
      status: book.status,
      lastEditedAt: book.lastEditedAt,
      pagesByChild: sql<number>`(SELECT count(*) FROM page p WHERE p.book_id = book.id
        AND (p.writer_contributor_id IN ${mine} OR p.illustrator_contributor_id IN ${mine}))`,
      onlyThisChild: sql<number>`book.id IN ${onlyMine}`,
    })
    .from(book)
    .where(
      and(
        eq(book.familyId, familyId),
        sql`EXISTS (SELECT 1 FROM contributor c WHERE c.book_id = book.id AND c.child_profile_id = ${id})`,
      ),
    )
    .orderBy(desc(book.lastEditedAt));
  const uploads = await ctx.db
    .select({ id: asset.id, kind: asset.kind, status: asset.status, createdAt: asset.createdAt, byteSize: asset.byteSize })
    .from(asset)
    .where(and(eq(asset.familyId, familyId), eq(asset.createdByChildProfileId, id)))
    .orderBy(desc(asset.createdAt));
  return {
    profile,
    books: books.map((b) => ({ ...b, pagesByChild: Number(b.pagesByChild), onlyThisChild: Boolean(b.onlyThisChild) })),
    uploads,
    // No AI feature exists yet, so no AI use is logged (SS-82 adds the log).
    aiUse: { built: false, entries: [] },
  };
}

/**
 * Everything held about each of the family's children, for the privacy
 * dashboard: the profile (never the PIN hash), the books they work on, the
 * files they made, and the AI-use log. Parents of the family only
 * (`childData.review`); no grown-up PIN needed to look, and it stays open
 * after consent is withdrawn.
 */
export async function getChildDataOverview(ctx: AccessContext, familyId: string): Promise<ChildDataOverview> {
  const family = await loadFamilyScope(ctx.db, familyId);
  await authorize(ctx, "childData.review", { type: "family", family }, { type: "family", id: familyId });
  const profiles = await ctx.db
    .select({
      id: childProfile.id,
      familyId: childProfile.familyId,
      nickname: childProfile.nickname,
      ageBand: childProfile.ageBand,
      avatar: childProfile.avatar,
      aiLevel: childProfile.aiLevel,
    })
    .from(childProfile)
    .where(eq(childProfile.familyId, familyId))
    .orderBy(asc(childProfile.createdAt));
  const children: ChildDataView[] = [];
  for (const profile of profiles) children.push(await childView(ctx, profile));
  return { children };
}

/** What a child-profile deletion removed. */
export interface ChildProfileDeletion {
  readonly pages: number;
  readonly books: number;
  readonly files: number;
  /** Files whose R2 objects couldn't be deleted straight away: the nightly retention job deletes them. */
  readonly filesPending: number;
}

/**
 * Delete a child's profile and everything linked to it (SS-66, retention
 * schedule row `child_profile`): the pages they're credited on, the books
 * only they worked on, every file they made or that sits on those pages or
 * books, their contributor rows, consents, sign-in attempts and kid-mode
 * sign-ins (by cascade). Books they share with others stay, without their
 * pages; book credits are generated from the remaining pages, so they update
 * by themselves. Needs the grown-up PIN (`childProfile.delete`); open without
 * VPC, so a parent can always delete.
 *
 * One D1 batch counts what goes (for the audit row), queues the R2 keys,
 * deletes the rows and writes the `child_profile.deleted` audit row (IDs and
 * counts only). Every statement selects its rows in SQL when the batch runs,
 * so a page or file added since the check goes too. The R2 objects are then
 * deleted straight away; any that fail stay queued for the nightly retention
 * job (`purgeDeletedMedia`).
 */
export async function deleteChildProfile(
  ctx: AccessContext,
  media: { readonly bucket: MediaBucket },
  childProfileId: string,
): Promise<ChildProfileDeletion> {
  const [row] = await ctx.db.select({ familyId: childProfile.familyId }).from(childProfile).where(eq(childProfile.id, childProfileId));
  const resource = row
    ? ({ type: "childProfile", family: await loadFamilyScope(ctx.db, row.familyId), childProfileId } as const)
    : null;
  await authorize(ctx, "childProfile.delete", resource, { type: "child_profile", id: childProfileId });
  if (!row) throw new Error("authorize() lets a missing profile through");
  const { familyId } = row;
  const parentUserId = ctx.actor.kind === "parent" ? ctx.actor.parentUserId : null;

  const requestId = crypto.randomUUID();
  const auditId = crypto.randomUUID();
  const assets = childAssets(familyId, childProfileId);
  const pages = childPages(familyId, childProfileId);
  const books = childOnlyBooks(familyId, childProfileId);
  const now = Date.now();

  // insert().select() lists every column in schema order (schema/safety.ts).
  // First, so its counts see the rows before they go; written only if the
  // profile is still there.
  const audit = ctx.db.insert(auditLog).select(sql`
    SELECT ${auditId}, ${now}, ${familyId}, 'parent', ${parentUserId}, 'child_profile.deleted', 'child_profile', ${childProfileId},
      json_object(
        'pages', (SELECT count(*) FROM page WHERE id IN ${pages}),
        'books', (SELECT count(*) FROM book WHERE id IN ${books}),
        'files', (SELECT count(*) FROM asset WHERE ${assets}))
    WHERE EXISTS (SELECT 1 FROM child_profile WHERE id = ${childProfileId} AND family_id = ${familyId})`);

  await ctx.db.batch([
    audit,
    queueAssetMedia(ctx.db, requestId, assets),
    ctx.db.delete(asset).where(assets),
    // Pages before books and the profile: both are found through the child's contributor rows.
    ctx.db.delete(page).where(sql`${page.id} IN ${pages}`),
    ctx.db.delete(book).where(sql`${book.id} IN ${books}`),
    ctx.db.delete(childProfile).where(and(eq(childProfile.id, childProfileId), eq(childProfile.familyId, familyId))),
  ]);

  const [written] = await ctx.db.select({ metadata: auditLog.metadata }).from(auditLog).where(eq(auditLog.id, auditId));
  // Deleted by a concurrent request between the check and the batch.
  if (!written) throw new AccessDeniedError("not_found");
  const counts = written.metadata ?? {};
  const filesPending = await purgeQueuedMedia(ctx.db, media.bucket, requestId);
  return {
    pages: Number(counts.pages ?? 0),
    books: Number(counts.books ?? 0),
    files: Number(counts.files ?? 0),
    filesPending,
  };
}
