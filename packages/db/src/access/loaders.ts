import type { AssetResource, BookResource, ConsentPurpose, FamilyScope, PageResource, PersonRef } from "@storybook-studio/policy";
import { and, asc, eq, inArray, isNotNull, isNull, or, sql } from "drizzle-orm";
import { asset, book, consentRecord, contributor, moderationFlag, orderItem, page, printJob } from "../schema";
import type { Database } from "./db";

// Loaders turn D1 rows into the attributes the policy decides on. They run
// before authorization, so they read only what the decision needs and never
// return row data to callers. Internal to the data-access modules.
//
// Reads that don't need each other's result run together (SS-236): every
// access function starts here, a page calls several, and each D1 query in a
// row is one more round trip to the database.

/** Print-job statuses that put a book in the staff print-QA queue. */
const activePrintStatuses = ["queued", "rendering", "rendered", "preflight_failed", "submitted", "in_production"] as const;

/**
 * The family's current family-wide consents. Consent rows are append-only,
 * so the latest row per purpose wins. Per-child consent rows
 * (`child_profile_id` set) aren't read here yet.
 */
export async function loadFamilyScope(db: Database, familyId: string): Promise<FamilyScope> {
  const rows = await db
    .select({ purpose: consentRecord.purpose, action: consentRecord.action })
    .from(consentRecord)
    .where(and(eq(consentRecord.familyId, familyId), isNull(consentRecord.childProfileId)))
    .orderBy(asc(consentRecord.recordedAt), asc(sql`rowid`));

  const latest = new Map<ConsentPurpose, "granted" | "revoked">();
  for (const row of rows) latest.set(row.purpose, row.action);

  const consents = new Set<ConsentPurpose>();
  for (const [purpose, action] of latest) if (action === "granted") consents.add(purpose);
  return { familyId, consents };
}

function personRef(row: { parentUserId: string | null; childProfileId: string | null }): PersonRef | null {
  if (row.parentUserId !== null) return { kind: "parent", parentUserId: row.parentUserId };
  if (row.childProfileId !== null) return { kind: "child", childProfileId: row.childProfileId };
  return null;
}

function dedupe(people: readonly PersonRef[]): PersonRef[] {
  const seen = new Set<string>();
  return people.filter((p) => {
    const key = p.kind === "parent" ? `p:${p.parentUserId}` : `c:${p.childProfileId}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/**
 * An open moderation flag on the book, or on any of its pages or assets
 * (a flag can point at a page or asset without setting `book_id`), a review
 * hold on the book (`needs_review` or `blocked`, SS-110), or an active print
 * job for the book.
 */
async function isUnderStaffReview(db: Database, bookId: string): Promise<boolean> {
  const held = db.select({ id: book.id }).from(book).where(and(eq(book.id, bookId), isNotNull(book.reviewHold)));

  const bookPages = db.select({ id: page.id }).from(page).where(eq(page.bookId, bookId));
  const bookAssets = db.select({ id: asset.id }).from(asset).where(eq(asset.bookId, bookId));
  const flag = db
    .select({ id: moderationFlag.id })
    .from(moderationFlag)
    .where(
      and(
        eq(moderationFlag.status, "open"),
        or(
          eq(moderationFlag.bookId, bookId),
          inArray(moderationFlag.pageId, bookPages),
          inArray(moderationFlag.assetId, bookAssets),
        ),
      ),
    )
    .limit(1);

  const job = db
    .select({ id: printJob.id })
    .from(printJob)
    .innerJoin(orderItem, eq(printJob.orderItemId, orderItem.id))
    .where(and(eq(orderItem.bookId, bookId), inArray(printJob.status, activePrintStatuses)))
    .limit(1);

  const found = await Promise.all([held, flag, job]);
  return found.some((rows) => rows.length > 0);
}

/** The book as the policy sees it, or null if there is no such book. */
export async function loadBookResource(db: Database, bookId: string): Promise<BookResource | null> {
  const [row] = await db.select({ id: book.id, familyId: book.familyId }).from(book).where(eq(book.id, bookId));
  if (!row) return null;

  const [people, family, underStaffReview] = await Promise.all([
    db
      .select({ parentUserId: contributor.parentUserId, childProfileId: contributor.childProfileId, role: contributor.role })
      .from(contributor)
      .where(eq(contributor.bookId, bookId)),
    loadFamilyScope(db, row.familyId),
    isUnderStaffReview(db, row.id),
  ]);

  return {
    type: "book",
    family,
    bookId: row.id,
    contributors: dedupe(people.map(personRef).filter((p): p is PersonRef => p !== null)),
    // The children's roles (SS-87): which parts of a page each may change.
    childRoles: people.flatMap((p) => (p.childProfileId ? [{ childProfileId: p.childProfileId, role: p.role }] : [])),
    underStaffReview,
  };
}

/** The page as the policy sees it (with its book and credits), or null. */
export async function loadPageResource(db: Database, pageId: string): Promise<PageResource | null> {
  const [row] = await db
    .select({
      id: page.id,
      bookId: page.bookId,
      writer: page.writerContributorId,
      illustrator: page.illustratorContributorId,
    })
    .from(page)
    .where(eq(page.id, pageId));
  if (!row) return null;

  const creditIds = [row.writer, row.illustrator].filter((id): id is string => id !== null);
  const [bookResource, credited] = await Promise.all([
    loadBookResource(db, row.bookId),
    creditIds.length === 0
      ? []
      : db
          .select({ parentUserId: contributor.parentUserId, childProfileId: contributor.childProfileId })
          .from(contributor)
          .where(inArray(contributor.id, creditIds)),
  ]);
  if (!bookResource) return null;

  return {
    type: "page",
    book: bookResource,
    pageId: row.id,
    credits: dedupe(credited.map(personRef).filter((p): p is PersonRef => p !== null)),
  };
}

/**
 * Every page of a book as a policy resource, in page order: one read of the
 * book, its pages and its credited contributors (the web flipbook viewer,
 * SS-102, asks about each page). Null for a missing book.
 */
export async function loadBookPageResources(db: Database, bookId: string): Promise<PageResource[] | null> {
  const [bookResource, rows, people] = await Promise.all([
    loadBookResource(db, bookId),
    db
      .select({ id: page.id, writer: page.writerContributorId, illustrator: page.illustratorContributorId })
      .from(page)
      .where(eq(page.bookId, bookId))
      .orderBy(asc(page.position)),
    db
      .select({ id: contributor.id, parentUserId: contributor.parentUserId, childProfileId: contributor.childProfileId })
      .from(contributor)
      .where(eq(contributor.bookId, bookId)),
  ]);
  if (!bookResource) return null;
  const byId = new Map(people.map((row) => [row.id, personRef(row)]));
  return rows.map((row) => ({
    type: "page",
    book: bookResource,
    pageId: row.id,
    credits: dedupe([row.writer, row.illustrator].map((id) => (id === null ? null : (byId.get(id) ?? null))).filter((p): p is PersonRef => p !== null)),
  }));
}

/** The asset as the policy sees it (with its book, if any, and its creator), or null. */
export async function loadAssetResource(db: Database, assetId: string): Promise<AssetResource | null> {
  const [row] = await db
    .select({
      id: asset.id,
      familyId: asset.familyId,
      bookId: asset.bookId,
      parentUserId: asset.createdByParentUserId,
      childProfileId: asset.createdByChildProfileId,
    })
    .from(asset)
    .where(eq(asset.id, assetId));
  if (!row) return null;

  let bookResource: BookResource | null = null;
  if (row.bookId !== null) {
    bookResource = await loadBookResource(db, row.bookId);
    // An asset filed under another family's book is a data error: treat it as missing.
    if (bookResource === null || bookResource.family.familyId !== row.familyId) return null;
  }

  return {
    type: "asset",
    family: bookResource?.family ?? (await loadFamilyScope(db, row.familyId)),
    assetId: row.id,
    book: bookResource,
    createdBy: personRef(row),
  };
}
