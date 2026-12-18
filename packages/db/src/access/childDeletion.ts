import { sql, type SQL } from "drizzle-orm";
import { asset, auditLog, book, childProfile, family, page, pageVersion, printJob } from "../schema";
import { and, eq } from "drizzle-orm";
import type { Database } from "./db";
import { dataExportDeletionStatements } from "./dataExport/store";
import { queueAssetMedia } from "./media/purge";
import { drawingsLeftByVersions } from "./pageVersionDrawings";

// Deleting one child's data (SS-66), shared by the parent's own deletion
// (childData.ts), the deletion 30 days after a consent withdrawal
// (withdrawal.ts), the inactive-account rule and deleting the whole account
// (accountDeletion.ts, SS-165). Internal to the data-access modules: callers authorize
// first. Every statement selects its rows in SQL when the batch runs, and
// writes nothing unless `guard` holds then (the legal hold, and for a
// withdrawal, that consent wasn't given again).

/**
 * The family is on legal hold (SS-108, SS-109): nothing of theirs may be
 * deleted. Thrown to the parent's deletion; the boundary shows a generic
 * message and never says why, so nothing tips anyone off about a report.
 */
export class DeletionOnHoldError extends Error {
  override readonly name = "DeletionOnHoldError";
  constructor() {
    super("Deletion paused");
  }
}

export async function isOnLegalHold(db: Database, familyId: string): Promise<boolean> {
  const [row] = await db.select({ held: family.legalHold }).from(family).where(eq(family.id, familyId));
  return row?.held === true;
}

/** SQL: the family is not on legal hold right now. */
export function notOnLegalHold(familyId: string): SQL {
  return sql`NOT COALESCE((SELECT legal_hold FROM family WHERE id = ${familyId}), 1)`;
}

/** The child's contributor rows. */
export function contributorIdsOf(childProfileId: string): SQL {
  return sql`(SELECT id FROM contributor WHERE child_profile_id = ${childProfileId})`;
}

/** Books of the family where this child is the only contributor. */
export function childOnlyBooks(familyId: string, childProfileId: string): SQL {
  return sql`(SELECT b.id FROM book b WHERE b.family_id = ${familyId}
    AND EXISTS (SELECT 1 FROM contributor c WHERE c.book_id = b.id AND c.child_profile_id = ${childProfileId})
    AND NOT EXISTS (SELECT 1 FROM contributor c WHERE c.book_id = b.id AND (c.child_profile_id IS NULL OR c.child_profile_id <> ${childProfileId})))`;
}

/** Pages of the family's books credited to this child, as writer or illustrator. */
export function childPages(familyId: string, childProfileId: string): SQL {
  const mine = contributorIdsOf(childProfileId);
  return sql`(SELECT p.id FROM page p JOIN book b ON b.id = p.book_id WHERE b.family_id = ${familyId}
    AND (p.writer_contributor_id IN ${mine} OR p.illustrator_contributor_id IN ${mine}))`;
}

/**
 * SQL on a `page_version` alias: a saved version (SS-76) that goes with the
 * child: on one of their pages, or holding their words or picture.
 */
export function childVersion(v: SQL, familyId: string, childProfileId: string): SQL {
  const mine = contributorIdsOf(childProfileId);
  return sql`(${v}.page_id IN ${childPages(familyId, childProfileId)} OR ${v}.writer_contributor_id IN ${mine} OR ${v}.illustrator_contributor_id IN ${mine})`;
}

/**
 * Assets that go with the child: what they made, the files on their pages
 * (the AI versions of their drawings included, SS-86), everything in books
 * only they worked on, and the print files (SS-97) of every book they worked
 * on, since those PDFs hold their pages and their nickname. Also the earlier
 * drawings page history keeps (SS-76) that only the child's versions (below)
 * still hold: a drawing another version or page keeps stays. And the
 * characters saved from their drawings (SS-75): deleting the picture deletes
 * the `character` row with it.
 */
export function childAssets(familyId: string, childProfileId: string): SQL {
  const pages = childPages(familyId, childProfileId);
  return sql`asset.family_id = ${familyId} AND (
    asset.created_by_child_profile_id = ${childProfileId}
    OR asset.id IN (SELECT asset_id FROM character WHERE family_id = ${familyId} AND child_profile_id = ${childProfileId})
    OR asset.id IN (SELECT original_asset_id FROM paper_drawing WHERE family_id = ${familyId} AND child_profile_id = ${childProfileId} AND original_asset_id IS NOT NULL)
    OR asset.id IN (SELECT cleaned_asset_id FROM paper_drawing WHERE family_id = ${familyId} AND child_profile_id = ${childProfileId} AND cleaned_asset_id IS NOT NULL)
    OR asset.id IN (SELECT raw_asset_id FROM paper_drawing WHERE family_id = ${familyId} AND child_profile_id = ${childProfileId} AND raw_asset_id IS NOT NULL)
    OR asset.book_id IN ${childOnlyBooks(familyId, childProfileId)}
    OR asset.id IN (SELECT drawing_asset_id FROM page WHERE id IN ${pages} AND drawing_asset_id IS NOT NULL)
    OR asset.id IN (SELECT narration_asset_id FROM page WHERE id IN ${pages} AND narration_asset_id IS NOT NULL)
    OR asset.id IN (SELECT asset_id FROM ai_version WHERE page_id IN ${pages})
    OR ${drawingsLeftByVersions((v) => childVersion(v, familyId, childProfileId), (p) => sql`${p}.id IN ${pages}`)}
    OR (asset.kind = 'print_pdf' AND asset.book_id IN (SELECT book_id FROM contributor WHERE child_profile_id = ${childProfileId})))`;
}

export interface ChildDeletion {
  readonly familyId: string;
  readonly childProfileId: string;
  /** Groups the R2 keys this deletion queues (media_deletion.request_id). */
  readonly requestId: string;
  /** The `child_profile.deleted` audit row's ID, to read back the counts. */
  readonly auditId: string;
  readonly actor: { readonly type: "parent" | "system"; readonly id: string | null };
  /** Why, for the audit row: the parent asked, 30 days after a withdrawal, an inactive account (SS-115), or the whole account deleted (SS-165). */
  readonly reason: "parent_request" | "consent_withdrawn" | "account_inactive" | "account_deleted";
  /** SQL that must hold when the batch runs, or nothing is written. */
  readonly guard: SQL;
}

/**
 * The statements that delete one child and everything linked to it, in
 * order, for one `db.batch`: the audit row first (its counts see the rows
 * before they go; IDs and counts only), then the R2 keys queued, the files,
 * the pages, the books only the child worked on, and the profile (whose
 * cascade takes contributors, consents, sign-in attempts and kid-mode
 * sign-ins). Pages and books are found through the child's contributor rows,
 * so the profile goes last. The family's download ZIPs (SS-166) go too: they
 * hold copies of the child's drawings and recordings.
 */
export function childDeletionStatements(db: Database, d: ChildDeletion) {
  const { familyId, childProfileId, guard } = d;
  const assets = childAssets(familyId, childProfileId);
  const pages = childPages(familyId, childProfileId);
  const books = childOnlyBooks(familyId, childProfileId);
  const now = Date.now();
  // insert().select() lists every column in schema order (schema/safety.ts).
  const audit = db.insert(auditLog).select(sql`
    SELECT ${d.auditId}, ${now}, ${familyId}, ${d.actor.type}, ${d.actor.id}, 'child_profile.deleted', 'child_profile', ${childProfileId},
      json_object(
        'reason', ${d.reason},
        'pages', (SELECT count(*) FROM page WHERE id IN ${pages}),
        'books', (SELECT count(*) FROM book WHERE id IN ${books}),
        'files', (SELECT count(*) FROM asset WHERE ${assets}))
    WHERE EXISTS (SELECT 1 FROM child_profile WHERE id = ${childProfileId} AND family_id = ${familyId}) AND ${guard}`);
  return [
    audit,
    // Print renders of the child's books (SS-97) go back to `queued`: their files are deleted below, and a
    // render in progress must not store PDFs that still hold the child's pages (savePrintRender needs
    // `rendering`). Jobs already at the printer are left alone.
    db
      .update(printJob)
      .set({ status: "queued", pdfAssetId: null, coverPdfAssetId: null, renderedAt: null, updatedAt: new Date(now) })
      .where(
        sql`${printJob.status} IN ('rendering', 'rendered', 'preflight_failed') AND ${printJob.orderItemId} IN (
          SELECT oi.id FROM order_item oi JOIN book b ON b.id = oi.book_id
          WHERE b.family_id = ${familyId} AND oi.book_id IN (SELECT book_id FROM contributor WHERE child_profile_id = ${childProfileId})) AND ${guard}`,
      ),
    queueAssetMedia(db, d.requestId, sql`(${assets}) AND ${guard}`),
    ...dataExportDeletionStatements(db, familyId, d.requestId, guard),
    db.delete(asset).where(sql`(${assets}) AND ${guard}`),
    // Saved versions holding the child's words or picture (SS-76), on any page: the credit of a version is who made it then.
    db.delete(pageVersion).where(sql`${childVersion(sql.raw("page_version"), familyId, childProfileId)} AND ${guard}`),
    db.delete(page).where(sql`${page.id} IN ${pages} AND ${guard}`),
    db.delete(book).where(sql`${book.id} IN ${books} AND ${guard}`),
    db.delete(childProfile).where(and(eq(childProfile.id, childProfileId), eq(childProfile.familyId, familyId), guard)),
  ] as const;
}
