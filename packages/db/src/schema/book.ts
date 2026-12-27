import { sql } from "drizzle-orm";
import {
  check,
  index,
  integer,
  sqliteTable,
  text,
  uniqueIndex,
  type AnySQLiteColumn,
} from "drizzle-orm/sqlite-core";
import { id, oneOf, timestamp, timestamps } from "./columns";
import {
  assetKinds,
  assetModerationNotes,
  assetModerationStatuses,
  assetStatuses,
  bookModes,
  bookStatuses,
  contributorRoles,
  pageLayouts,
  pageVersionReasons,
  reviewHolds,
  storyPageCounts,
} from "./enums";
import { childProfile, family, parentUser } from "./family";

/**
 * A book, owned by one family. `last_edited_at` drives the retention job for
 * abandoned drafts (SS-115). Book credits are not stored: they are generated
 * from page credits, so parents can't edit them.
 */
export const book = sqliteTable(
  "book",
  {
    id: id(),
    familyId: text("family_id")
      .notNull()
      .references(() => family.id, { onDelete: "cascade" }),
    title: text("title").notNull().default(""),
    mode: text("mode", { enum: bookModes }).notNull(),
    status: text("status", { enum: bookStatuses }).notNull().default("draft"),
    /**
     * When the title last changed (SS-106). A reviewer's decision on a
     * story-text flag holds only for the text it reviewed; `updated_at`
     * changes with every page save and status change, so it can't say that.
     */
    titleUpdatedAt: timestamp("title_updated_at"),
    /**
     * A staff review hold (SS-110), apart from open flags: `needs_review` (set
     * by the retention backstop when it deletes a flag nobody resolved) or
     * `blocked` (set by a reviewer). The release gate refuses while it is set;
     * only a reviewer clears it. No content.
     */
    reviewHold: text("review_hold", { enum: reviewHolds }),
    /** When the review hold was set, for the time-to-resolve metric. */
    reviewHoldAt: timestamp("review_hold_at"),
    /** Who set the hold: the first reviewer who blocked it, or `job:retention` for `needs_review`. */
    reviewHoldBy: text("review_hold_by"),
    /**
     * True when two different reviewers are needed to lift the hold: a block
     * of a child-safety flag or of an escalated flag set (or joined) it, or the
     * retention backstop deleted such a flag unresolved. Then a reviewer other
     * than the one who set it must clear it (the SS-109 second-reviewer rule),
     * so a block can't become a one-person release.
     */
    reviewHoldTwoReviewers: integer("review_hold_two_reviewers", { mode: "boolean" }).notNull().default(false),
    /**
     * Counts changes to what the book prints (SS-96): its title, pages, cover,
     * theme and chosen pictures. Only the triggers in
     * `0024_add_book_content_revision.sql` change it, whichever code path
     * edits the book, and the same triggers send an approved book back to
     * `review`. `approveBook` approves only the revision it checked.
     */
    contentRevision: integer("content_revision").notNull().default(0),
    /**
     * Whether the printed book ends with the "Original art" spread (SS-131):
     * the child's own drawing for each page that prints an AI version. The
     * grown-up chooses it when approving, so only `approveBook` writes it, in
     * the approving UPDATE: it always says what the approved book prints, and
     * the content-revision triggers needn't watch it.
     */
    originalArtSpread: integer("original_art_spread", { mode: "boolean" }).notNull().default(false),
    lastEditedAt: timestamp("last_edited_at")
      .notNull()
      .$defaultFn(() => new Date()),
    ...timestamps(),
  },
  (t) => [
    index("book_family_idx").on(t.familyId),
    index("book_status_last_edited_idx").on(t.status, t.lastEditedAt),
    check("book_mode_check", oneOf(t.mode, bookModes)),
    check("book_status_check", oneOf(t.status, bookStatuses)),
    check("book_review_hold_check", oneOf(t.reviewHold, reviewHolds)),
  ],
);

/**
 * A file in R2 (drawing, upload, narration, print PDF...). D1 holds only the
 * metadata and the R2 key; files are served through signed, short-lived URLs.
 *
 * - Assets with a `book_id` are deleted with the book (narration included).
 * - `delete_after` marks raw uploads for deletion once processed (SS-115).
 * - Deleting a row does not delete the R2 object; the retention jobs do both.
 */
export const asset = sqliteTable(
  "asset",
  {
    id: id(),
    familyId: text("family_id")
      .notNull()
      .references(() => family.id, { onDelete: "cascade" }),
    bookId: text("book_id").references(() => book.id, { onDelete: "cascade" }),
    kind: text("kind", { enum: assetKinds }).notNull(),
    status: text("status", { enum: assetStatuses }).notNull().default("pending"),
    r2Key: text("r2_key").notNull().unique(),
    contentType: text("content_type").notNull(),
    byteSize: integer("byte_size"),
    createdByParentUserId: text("created_by_parent_user_id").references(() => parentUser.id, {
      onDelete: "set null",
    }),
    createdByChildProfileId: text("created_by_child_profile_id").references(() => childProfile.id, {
      onDelete: "set null",
    }),
    deleteAfter: timestamp("delete_after"),
    createdAt: timestamp("created_at")
      .notNull()
      .$defaultFn(() => new Date()),
    /** Image moderation (SS-107). See `assetModerationStatuses`. Never holds what was found, only this state. */
    moderationStatus: text("moderation_status", { enum: assetModerationStatuses }).notNull().default("unchecked"),
    /** When moderation last decided (passed or blocked), else null. */
    moderatedAt: timestamp("moderated_at"),
    /** What moderation noted for the parent on a picture it let through (SS-205), else null. Set once, never cleared. */
    moderationNote: text("moderation_note", { enum: assetModerationNotes }),
  },
  (t) => [
    index("asset_family_idx").on(t.familyId),
    index("asset_book_idx").on(t.bookId),
    index("asset_delete_after_idx").on(t.deleteAfter),
    check("asset_kind_check", oneOf(t.kind, assetKinds)),
    check("asset_status_check", oneOf(t.status, assetStatuses)),
    check("asset_moderation_status_check", oneOf(t.moderationStatus, assetModerationStatuses)),
    check("asset_moderation_note_check", oneOf(t.moderationNote, assetModerationNotes)),
    check("asset_byte_size_check", sql`${t.byteSize} is null or ${t.byteSize} >= 0`),
  ],
);

/**
 * Someone who works on a book: exactly one of a parent user (from this family
 * or an invited adult) or a child profile, in one role. One row per role.
 */
export const contributor = sqliteTable(
  "contributor",
  {
    id: id(),
    bookId: text("book_id")
      .notNull()
      .references(() => book.id, { onDelete: "cascade" }),
    parentUserId: text("parent_user_id").references(() => parentUser.id, { onDelete: "cascade" }),
    childProfileId: text("child_profile_id").references(() => childProfile.id, {
      onDelete: "cascade",
    }),
    role: text("role", { enum: contributorRoles }).notNull(),
    invitedByParentUserId: text("invited_by_parent_user_id").references(() => parentUser.id, {
      onDelete: "set null",
    }),
    createdAt: timestamp("created_at")
      .notNull()
      .$defaultFn(() => new Date()),
  },
  (t) => [
    index("contributor_book_idx").on(t.bookId),
    uniqueIndex("contributor_parent_role_unique")
      .on(t.bookId, t.parentUserId, t.role)
      .where(sql`${t.parentUserId} is not null`),
    uniqueIndex("contributor_child_role_unique")
      .on(t.bookId, t.childProfileId, t.role)
      .where(sql`${t.childProfileId} is not null`),
    check("contributor_role_check", oneOf(t.role, contributorRoles)),
    check(
      "contributor_exactly_one_person_check",
      sql`(${t.parentUserId} is null) <> (${t.childProfileId} is null)`,
    ),
  ],
);

/**
 * The story planner's output: the chosen structure and the child's answers.
 * `pageIdeas` (SS-234) holds AI page ideas, offered and in use, apart from
 * the answers, which stay the author's own (src/access/pageIdeas.ts).
 */
export const storyPlan = sqliteTable(
  "story_plan",
  {
    id: id(),
    bookId: text("book_id")
      .notNull()
      .unique()
      .references(() => book.id, { onDelete: "cascade" }),
    structure: text("structure").notNull(),
    answers: text("answers", { mode: "json" }).$type<Record<string, unknown>>().notNull().default({}),
    pageCount: integer("page_count"),
    pageIdeas: text("page_ideas", { mode: "json" }).$type<unknown>(),
    ...timestamps(),
  },
  (t) => [check("story_plan_page_count_check", sql`${t.pageCount} is null or ${t.pageCount} in (${sql.raw(storyPageCounts.join(", "))})`)],
);

/**
 * One page of a book. The writer and illustrator credits point at
 * contributors; the title-page credits are generated from them.
 */
/** The AI drafts that put words on a page (SS-248). Checked by the data-access layer: a CHECK would rebuild `page`. */
export const wordsDraftKinds = ["story", "page"] as const;

export const page = sqliteTable(
  "page",
  {
    id: id(),
    bookId: text("book_id")
      .notNull()
      .references(() => book.id, { onDelete: "cascade" }),
    position: integer("position").notNull(),
    layout: text("layout", { enum: pageLayouts }).notNull().default("picture_top"),
    text: text("text").notNull().default(""),
    /** When the text last changed (SS-106), for story-text review decisions. Layout and credit changes don't move it. */
    textUpdatedAt: timestamp("text_updated_at"),
    /**
     * Which AI draft put words on this page (SS-248): a `story` draft (the
     * page's first words, so they can be undone) or a `page` draft (added to
     * or in place of the author's own). Null: none, or undone. It labels the
     * page and counts its `draft_kept` log rows in the credit.
     */
    wordsDraft: text("words_draft", { enum: wordsDraftKinds }),
    drawingAssetId: text("drawing_asset_id").references(() => asset.id, { onDelete: "set null" }),
    narrationAssetId: text("narration_asset_id").references(() => asset.id, {
      onDelete: "set null",
    }),
    writerContributorId: text("writer_contributor_id").references(() => contributor.id, {
      onDelete: "set null",
    }),
    illustratorContributorId: text("illustrator_contributor_id").references(() => contributor.id, {
      onDelete: "set null",
    }),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex("page_book_position_unique").on(t.bookId, t.position),
    check("page_layout_check", oneOf(t.layout, pageLayouts)),
    check("page_position_check", sql`${t.position} >= 0`),
  ],
);

/** Cover and front matter. The author image is never shown in public copies. */
export const cover = sqliteTable("cover", {
  id: id(),
  bookId: text("book_id")
    .notNull()
    .unique()
    .references(() => book.id, { onDelete: "cascade" }),
  title: text("title").notNull().default(""),
  backBlurb: text("back_blurb"),
  dedication: text("dedication"),
  // When each field's text last changed (SS-106): a reviewer's decision on a
  // story-text flag holds only for the words it reviewed, field by field.
  titleUpdatedAt: timestamp("title_updated_at"),
  backBlurbUpdatedAt: timestamp("back_blurb_updated_at"),
  dedicationUpdatedAt: timestamp("dedication_updated_at"),
  frontImageAssetId: text("front_image_asset_id").references(() => asset.id, {
    onDelete: "set null",
  }),
  authorImageAssetId: text("author_image_asset_id").references(() => asset.id, {
    onDelete: "set null",
  }),
  ...timestamps(),
});

/** The book's theme: keys into the print-safe catalog of fonts, palettes and borders. */
export const theme = sqliteTable("theme", {
  id: id(),
  bookId: text("book_id")
    .notNull()
    .unique()
    .references(() => book.id, { onDelete: "cascade" }),
  fontKey: text("font_key").notNull(),
  paletteKey: text("palette_key").notNull(),
  borderKey: text("border_key"),
  ...timestamps(),
});

/**
 * A saved version of one page (SS-76, product plan §4 "Version history"): the
 * page's words, layout and drawing as they were, so any page can be put back.
 * Saved on meaningful edits and right before an AI change or a restore
 * (`pageVersionReasons`; `packages/db/src/access/pageVersions.ts`).
 *
 * - The drawing is the page's own drawing asset at the time (a book asset in
 *   R2), kept instead of deleted when the page gets a new one. Deleting the
 *   asset deletes the version (it couldn't be restored whole).
 * - Credits are who was credited then; restoring puts them back with the
 *   words or picture they belong to. A removed contributor leaves null.
 * - Deleted with the page, the book and the family, by the retention rule
 *   `page-versions` (age and count), and with the child whose work it holds
 *   (childDeletion.ts). Never an AI picture: those are `ai_version` rows.
 */
export const pageVersion = sqliteTable(
  "page_version",
  {
    id: id(),
    familyId: text("family_id")
      .notNull()
      .references(() => family.id, { onDelete: "cascade" }),
    bookId: text("book_id")
      .notNull()
      .references(() => book.id, { onDelete: "cascade" }),
    pageId: text("page_id")
      .notNull()
      .references((): AnySQLiteColumn => page.id, { onDelete: "cascade" }),
    reason: text("reason", { enum: pageVersionReasons }).notNull(),
    text: text("text").notNull(),
    layout: text("layout", { enum: pageLayouts }).notNull(),
    drawingAssetId: text("drawing_asset_id").references(() => asset.id, { onDelete: "cascade" }),
    writerContributorId: text("writer_contributor_id").references(() => contributor.id, { onDelete: "set null" }),
    illustratorContributorId: text("illustrator_contributor_id").references(() => contributor.id, { onDelete: "set null" }),
    /** When the page last looked like this: the save that replaced it, or a later save that found it the same. */
    savedAt: timestamp("saved_at").notNull(),
    /** The page's `words_draft` then, so its AI label and credit come back with its words (SS-248). */
    wordsDraft: text("words_draft", { enum: wordsDraftKinds }),
  },
  (t) => [
    index("page_version_page_idx").on(t.pageId, t.savedAt),
    index("page_version_family_idx").on(t.familyId, t.savedAt),
    index("page_version_drawing_idx").on(t.drawingAssetId),
    check("page_version_reason_check", oneOf(t.reason, pageVersionReasons)),
    check("page_version_layout_check", oneOf(t.layout, pageLayouts)),
  ],
);
