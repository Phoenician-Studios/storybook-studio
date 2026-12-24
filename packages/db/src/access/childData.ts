import { and, asc, desc, eq, sql } from "drizzle-orm";
import { aiUseLog, asset, assetKinds, assetStatuses, auditLog, book, bookModes, bookStatuses, childProfile, page, pageVersion, shareLink, storyPlan } from "../schema";
import { authorize } from "./authorize";
import type { AccessContext } from "./context";
import { AccessDeniedError } from "./errors";
import { loadFamilyScope } from "./loaders";
import type { MediaBucket } from "./media/context";
import { purgeQueuedMedia } from "./media/purge";
import { childDeletionStatements, childOnlyBooks, childPages, contributorIdsOf, DeletionOnHoldError, isOnLegalHold, notOnLegalHold } from "./childDeletion";
import type { ChildProfileView } from "./childProfiles";
import { loadViewLog, type ShareViewEntry } from "./shareLinkViews";
import { scheduledDeletionFor } from "./withdrawal";
import { shownTitle } from "./shownTitle";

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
 * One entry of the per-book AI-use log (SS-82, CLAUDE.md: feature, page,
 * model, time; never content), as the dashboard lists it for a child: the AI
 * calls the child made, and every AI call on a page credited to them.
 */
export interface AiUseEntry {
  readonly bookId: string;
  readonly pageId: string | null;
  readonly feature: string;
  readonly provider: string;
  readonly model: string;
  /**
   * Who made the call: this child (in kid mode), another child of the family
   * on this child's page, or a grown-up on this child's page. Another child
   * is never named here, so one child's entry doesn't carry a sibling's ID.
   */
  readonly madeBy: "child" | "another_child" | "grown_up";
  readonly occurredAt: Date;
}

/**
 * The record of a private family share link to a book the child works on
 * (SS-103): which book and when, never the link or its hash.
 */
export interface ChildShareLinkView {
  readonly id: string;
  readonly bookId: string;
  readonly createdAt: Date;
  readonly expiresAt: Date;
  /** Set once it was turned off. The record goes at the next hourly clean-up. */
  readonly revokedAt: Date | null;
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
  readonly shareLinks: readonly ChildShareLinkView[];
}

export interface ChildDataOverview {
  readonly children: readonly ChildDataView[];
  /** When all of it will be deleted after a consent withdrawal (SS-66), or null. */
  readonly scheduledDeletion: Date | null;
}

async function childView(ctx: AccessContext, profile: ChildProfileView): Promise<ChildDataView> {
  const { familyId, id } = profile;
  const mine = contributorIdsOf(id);
  const onlyMine = childOnlyBooks(familyId, id);
  const books = await ctx.db
    .select({
      id: book.id,
      title: shownTitle,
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
    // What the child made, the characters saved from their drawings by someone else (SS-75), and
    // the paper drawings a grown-up uploaded for them (SS-74).
    .where(
      and(
        eq(asset.familyId, familyId),
        sql`(${asset.createdByChildProfileId} = ${id}
          OR ${asset.id} IN (SELECT asset_id FROM character WHERE family_id = ${familyId} AND child_profile_id = ${id})
          OR ${asset.id} IN (SELECT original_asset_id FROM paper_drawing WHERE family_id = ${familyId} AND child_profile_id = ${id} AND original_asset_id IS NOT NULL)
          OR ${asset.id} IN (SELECT cleaned_asset_id FROM paper_drawing WHERE family_id = ${familyId} AND child_profile_id = ${id} AND cleaned_asset_id IS NOT NULL))`,
      ),
    )
    .orderBy(desc(asset.createdAt));
  const aiUse = await ctx.db
    .select({
      bookId: aiUseLog.bookId,
      pageId: aiUseLog.pageId,
      feature: aiUseLog.feature,
      provider: aiUseLog.provider,
      model: aiUseLog.model,
      actorType: aiUseLog.actorType,
      actingChild: aiUseLog.childProfileId,
      occurredAt: aiUseLog.occurredAt,
    })
    .from(aiUseLog)
    .where(
      and(
        eq(aiUseLog.familyId, familyId),
        sql`(${aiUseLog.childProfileId} = ${id} OR ${aiUseLog.pageId} IN ${childPages(familyId, id)})`,
      ),
    )
    .orderBy(desc(aiUseLog.occurredAt));
  const shareLinks = await ctx.db
    .select({ id: shareLink.id, bookId: shareLink.bookId, createdAt: shareLink.createdAt, expiresAt: shareLink.expiresAt, revokedAt: shareLink.revokedAt })
    .from(shareLink)
    .where(and(eq(shareLink.familyId, familyId), sql`EXISTS (SELECT 1 FROM contributor c WHERE c.book_id = ${shareLink.bookId} AND c.child_profile_id = ${id})`))
    .orderBy(desc(shareLink.createdAt));
  return {
    profile,
    shareLinks,
    books: books.map((b) => ({ ...b, pagesByChild: Number(b.pagesByChild), onlyThisChild: Boolean(b.onlyThisChild) })),
    uploads,
    // The per-book AI-use log (SS-82).
    aiUse: {
      built: true,
      entries: aiUse.map(({ actorType, actingChild, ...e }) => ({
        ...e,
        madeBy: actorType !== "child" ? "grown_up" : actingChild === id ? "child" : "another_child",
      })),
    },
  };
}

/**
 * Everything held about each of the family's children, for the privacy
 * dashboard: the profile (never the PIN hash), the books they work on, the
 * files they made, the AI-use log and the share links to their books. Parents of the family only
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
  return { children, scheduledDeletion: await scheduledDeletionFor(ctx.db, familyId) };
}

/** One page of the child's, in the export: their words, never another person's. */
export interface ExportedPage {
  readonly position: number;
  readonly layout: string;
  readonly text: string;
  readonly hasDrawing: boolean;
}

export interface ExportedChild {
  readonly profile: Omit<ChildProfileView, "familyId">;
  readonly books: readonly (Omit<ChildBookView, "lastEditedAt"> & {
    readonly lastEditedAt: string;
    readonly pages: readonly ExportedPage[];
    /** Earlier versions of pages credited to the child then (SS-76 page history), newest first. */
    readonly earlierVersions: readonly (ExportedPage & { readonly savedAt: string })[];
    /** The book's story plan (SS-67): the planner's answers, as entered, and any AI page ideas kept with them (SS-234). */
    readonly storyPlan: { readonly structure: string; readonly answers: Record<string, unknown>; readonly aiPageIdeas: unknown } | null;
  })[];
  readonly files: readonly (Omit<ChildUploadView, "createdAt"> & { readonly createdAt: string })[];
  readonly aiUse: PlannedSection<AiUseEntry>;
  /** Share links to the child's books (SS-103): dates, and when each was opened (SS-105). Never the link. */
  readonly shareLinks: readonly {
    readonly bookId: string;
    readonly createdAt: string;
    readonly expiresAt: string;
    readonly revokedAt: string | null;
    readonly views: readonly (Omit<ShareViewEntry, "viewedAt"> & { readonly viewedAt: string })[];
  }[];
}

/** The download (SS-66): JSON, so a parent can keep it or move it elsewhere. */
export interface ChildDataExport {
  readonly format: "storybook-studio-child-data";
  readonly version: 1;
  readonly exportedAt: string;
  readonly scheduledDeletion: string | null;
  readonly children: readonly ExportedChild[];
  /** What the file doesn't hold, in plain words. */
  readonly notes: readonly string[];
}

/**
 * Everything held about the family's children, as a download (SS-66): each
 * child's profile (never the PIN hash), their books with the words of the
 * pages they're credited on, the earlier versions of those pages (SS-76), each book's story plan, the list of their files and the AI-use log.
 * The drawings themselves stay in R2 and are listed by kind and date.
 * Behind the grown-up PIN (`childData.export`), open without VPC so it works
 * during the 30 days after a withdrawal. Writes a `child_data.exported`
 * audit row (counts only).
 */
export async function exportChildData(ctx: AccessContext, familyId: string): Promise<ChildDataExport> {
  const family = await loadFamilyScope(ctx.db, familyId);
  await authorize(ctx, "childData.export", { type: "family", family }, { type: "family", id: familyId });
  const overview = await getChildDataOverview(ctx, familyId);
  const children: ExportedChild[] = [];
  for (const child of overview.children) {
    const mine = contributorIdsOf(child.profile.id);
    const books = [];
    for (const b of child.books) {
      const pages = await ctx.db
        .select({ position: page.position, layout: page.layout, text: page.text, drawing: page.drawingAssetId })
        .from(page)
        .where(and(eq(page.bookId, b.id), sql`(page.writer_contributor_id IN ${mine} OR page.illustrator_contributor_id IN ${mine})`))
        .orderBy(asc(page.position));
      const [plan] = await ctx.db.select({ structure: storyPlan.structure, answers: storyPlan.answers, aiPageIdeas: storyPlan.pageIdeas }).from(storyPlan).where(eq(storyPlan.bookId, b.id));
      const versions = await ctx.db
        .select({ position: page.position, layout: pageVersion.layout, text: pageVersion.text, drawing: pageVersion.drawingAssetId, savedAt: pageVersion.savedAt })
        .from(pageVersion)
        .innerJoin(page, eq(page.id, pageVersion.pageId))
        .where(and(eq(pageVersion.bookId, b.id), sql`(page_version.writer_contributor_id IN ${mine} OR page_version.illustrator_contributor_id IN ${mine})`))
        .orderBy(asc(page.position), desc(pageVersion.savedAt));
      books.push({
        ...b,
        lastEditedAt: b.lastEditedAt.toISOString(),
        pages: pages.map((p) => ({ position: p.position, layout: p.layout, text: p.text, hasDrawing: p.drawing !== null })),
        earlierVersions: versions.map((v) => ({ position: v.position, layout: v.layout, text: v.text, hasDrawing: v.drawing !== null, savedAt: v.savedAt.toISOString() })),
        storyPlan: plan ?? null,
      });
    }
    const shareLinks = [];
    for (const l of child.shareLinks) {
      const views = await loadViewLog(ctx.db, l.id);
      shareLinks.push({
        bookId: l.bookId,
        createdAt: l.createdAt.toISOString(),
        expiresAt: l.expiresAt.toISOString(),
        revokedAt: l.revokedAt?.toISOString() ?? null,
        views: views.map((v) => ({ ...v, viewedAt: v.viewedAt.toISOString() })),
      });
    }
    const { id, nickname, ageBand, avatar, aiLevel } = child.profile;
    children.push({
      profile: { id, nickname, ageBand, avatar, aiLevel },
      books,
      files: child.uploads.map((u) => ({ ...u, createdAt: u.createdAt.toISOString() })),
      aiUse: child.aiUse,
      shareLinks,
    });
  }
  await ctx.db.insert(auditLog).values({
    familyId,
    actorType: "parent",
    actorId: ctx.actor.kind === "parent" ? ctx.actor.parentUserId : null,
    action: "child_data.exported",
    resourceType: "family",
    resourceId: familyId,
    metadata: { children: children.length },
  });
  return {
    format: "storybook-studio-child-data",
    version: 1,
    exportedAt: new Date().toISOString(),
    scheduledDeletion: overview.scheduledDeletion?.toISOString() ?? null,
    children,
    notes: [
      "The PIN is not included: we only keep a scrambled code we can’t read back.",
      "Drawings and other files are listed by kind and date. Open each book in Storybook Studio to see or print them.",
      "For each share link, “views” says when it was opened (to the minute, UTC), the kind of device and browser, and how many times. We don’t know or keep who opened it.",
    ],
  };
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
 * so a page or file added since the check goes too, and writes nothing while
 * the family is on legal hold (DeletionOnHoldError). The R2 objects are then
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
  if (await isOnLegalHold(ctx.db, familyId)) throw new DeletionOnHoldError();

  const requestId = crypto.randomUUID();
  const auditId = crypto.randomUUID();
  await ctx.db.batch(
    childDeletionStatements(ctx.db, {
      familyId,
      childProfileId,
      requestId,
      auditId,
      actor: { type: "parent", id: ctx.actor.kind === "parent" ? ctx.actor.parentUserId : null },
      reason: "parent_request",
      guard: notOnLegalHold(familyId),
    }),
  );

  const [written] = await ctx.db.select({ metadata: auditLog.metadata }).from(auditLog).where(eq(auditLog.id, auditId));
  if (!written) {
    // A hold set, or the profile deleted, between the check and the batch: nothing was written.
    if (await isOnLegalHold(ctx.db, familyId)) throw new DeletionOnHoldError();
    throw new AccessDeniedError("not_found");
  }
  const counts = written.metadata ?? {};
  const filesPending = await purgeQueuedMedia(ctx.db, media.bucket, requestId);
  return {
    pages: Number(counts.pages ?? 0),
    books: Number(counts.books ?? 0),
    files: Number(counts.files ?? 0),
    filesPending,
  };
}
