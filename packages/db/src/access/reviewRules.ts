// Who may decide or lift a review item (SS-110): the one place the
// second-reviewer rule lives. Pure functions, no I/O.
//
// The rule (SS-109 protocol, interim, pending attorney and child-safety expert
// review): a review item "needs two reviewers" when a child-safety flag is
// behind it (possible abuse, grooming, sexual content, self-harm) or when a
// reviewer escalated it for a second opinion. Such an item has a "first
// reviewer" (whoever escalated the flag, blocked it, or escalated the
// backstop's hold), and only a different staff member may clear it as fine.
// Blocking is never restricted: it is the safe direction.
//
// Every decision path uses these functions:
// - approving a flag              → `flagProvenance`, then `clearRefusal`
// - blocking a flag or a book     → `provenanceAfterBlock` (the hold it leaves)
// - the retention backstop        → `provenanceAfterBackstop` (the hold it leaves)
// - lifting a hold                → `holdProvenance`, then `clearRefusal`
// - escalating a backstop hold    → `escalateRefusal`
// - a parent keeping a flag for a private print (SS-173)
//                                 → `parentKeepRefusal`, and
//                                   `parentKeepCounts` in the release gate
// The data-access code writes the same results in SQL so they hold under
// concurrent writes; staffReview.authz.test.ts checks every path against
// these functions, table-driven, so a new path can't skip the rule.

/** The retention job, as a hold's setter. Never a reviewer. */
export const jobReviewer = "job:retention";

/** Categories that always need two reviewers (SS-109). */
export const twoReviewerCategories = ["abuse_disclosure", "grooming", "sexual_content", "self_harm"] as const;

/** What the rule needs to know about an item. */
export interface ReviewProvenance {
  /** Two different reviewers are needed to clear it. */
  readonly twoReviewers: boolean;
  /**
   * The first reviewer: a staff ID, `jobReviewer` when the retention job set
   * the hold and no one has looked yet, or null when no one has.
   */
  readonly firstReviewer: string | null;
}

/** A book's review hold as stored. */
export interface HoldState {
  readonly hold: "needs_review" | "blocked";
  readonly heldBy: string | null;
  readonly twoReviewers: boolean;
}

/** What a hold's provenance columns become. */
export interface HoldProvenance {
  readonly heldBy: string;
  readonly twoReviewers: boolean;
}

function isTwoReviewerCategory(category: string): boolean {
  return (twoReviewerCategories as readonly string[]).includes(category);
}

/** A flag's provenance: two reviewers for a child-safety category or an escalation; the escalator is the first. */
export function flagProvenance(flag: { readonly category: string; readonly escalatedBy: string | null }): ReviewProvenance {
  return { twoReviewers: isTwoReviewerCategory(flag.category) || flag.escalatedBy !== null, firstReviewer: flag.escalatedBy };
}

/** A hold's provenance, from its stored columns. */
export function holdProvenance(hold: HoldState): ReviewProvenance {
  return { twoReviewers: hold.twoReviewers, firstReviewer: hold.heldBy };
}

/**
 * Why `staffId` may not clear an item as fine (approve a flag, lift a hold),
 * or null when they may. A two-reviewer item needs a first reviewer who is a
 * person, and someone other than them.
 */
export function clearRefusal(provenance: ReviewProvenance, staffId: string): "second_reviewer_required" | null {
  if (!provenance.twoReviewers) return null;
  const first = provenance.firstReviewer;
  if (first === null || first === jobReviewer || first === staffId) return "second_reviewer_required";
  return null;
}

/**
 * Why `staffId` may not escalate a hold, or null. Only a two-reviewer hold the
 * retention job set, which no one has looked at yet: the escalating reviewer
 * becomes its first reviewer.
 */
export function escalateRefusal(hold: HoldState): "not_for_this_category" | "already_escalated" | null {
  if (!hold.twoReviewers) return "not_for_this_category";
  if (hold.heldBy !== jobReviewer) return "already_escalated";
  return null;
}

/**
 * The hold a block leaves. `blocked` is the provenance of what was blocked
 * (the flag, or nothing for a book-level block). The two-reviewer mark is
 * never dropped while a hold stands. The setter is the first blocker, except
 * that a block bringing in the two-reviewer mark makes its own reviewer the
 * setter (they reviewed the flag that needs two), and a hold the job set
 * becomes the blocker's.
 */
export function provenanceAfterBlock(existing: HoldState | null, blocked: ReviewProvenance, blocker: string): HoldProvenance {
  const twoReviewers = (existing?.twoReviewers ?? false) || blocked.twoReviewers;
  if (existing === null || existing.hold !== "blocked" || existing.heldBy === null || existing.heldBy === jobReviewer) {
    return { heldBy: blocker, twoReviewers };
  }
  if (blocked.twoReviewers && !existing.twoReviewers) return { heldBy: blocker, twoReviewers };
  return { heldBy: existing.heldBy, twoReviewers };
}

/**
 * The hold the retention backstop leaves when it deletes an unresolved flag
 * that held the book (`deletedTwoReviewers`: a child-safety or escalated flag
 * was among them). A new hold is the job's. An existing hold keeps its kind;
 * if it gains the two-reviewer mark, it goes back to the job, so a reviewer
 * escalates it before a second one lifts it.
 */
export function provenanceAfterBackstop(existing: HoldState | null, deletedTwoReviewers: boolean): HoldState {
  if (existing === null) return { hold: "needs_review", heldBy: jobReviewer, twoReviewers: deletedTwoReviewers };
  if (deletedTwoReviewers && !existing.twoReviewers) return { hold: existing.hold, heldBy: jobReviewer, twoReviewers: true };
  // Otherwise the existing hold stands as it is.
  return existing;
}

// --- The parent's narrow path (SS-173, user decision 2026-12-14) ------------
//
// A parent may keep a personal-information flag on the book's own stored
// story text for a private print only: the copy shipped to the family. The
// flag stays open, so share links, the gallery and any public copy still
// need masking or a reviewer (SS-111 item 6), and staff still see it. It
// never applies to another category, to a flag a reviewer has decided on
// (escalated, change requested), or while a staff review hold is on the
// book. Interim, pending attorney review: the parent is the one consenting
// under COPPA to their own child's information in a private copy.

/** The only categories a parent may keep for a private print. */
export const parentKeepableCategories = ["personal_info"] as const;

/** What the parent rule needs to know about a flag. */
export interface KeepableFlag {
  readonly source: string;
  readonly category: string;
  /** The story-text field, or null for a flag that isn't on story text. */
  readonly field: string | null;
  /** A reviewer's latest decision, or null. */
  readonly decision: string | null;
  readonly escalatedBy: string | null;
}

export type ParentKeepRefusal = "not_for_this_category" | "staff_review" | "review_hold";

/**
 * Why a parent may not keep `flag` for a private print, or null when they
 * may. `hold` is the book's review hold, if any.
 */
export function parentKeepRefusal(flag: KeepableFlag, hold: HoldState | null): ParentKeepRefusal | null {
  // Personal information in the book's own stored text only. A suggestion
  // isn't stored, so there are no words a keep could be tied to.
  if (flag.source !== "text_filter" || flag.field === null || flag.field === "suggestion") return "not_for_this_category";
  if (!(parentKeepableCategories as readonly string[]).includes(flag.category)) return "not_for_this_category";
  // Defence in depth: never a category that needs two reviewers.
  if (isTwoReviewerCategory(flag.category)) return "not_for_this_category";
  // A reviewer has looked at it: escalated, change requested, or any other decision.
  if (flag.decision !== null || flagProvenance(flag).twoReviewers) return "staff_review";
  if (hold !== null) return "review_hold";
  return null;
}

/** A stored keep, as the flag holds it. */
export interface StoredKeep {
  /** The field revision the parent kept, or null when no keep is stored. */
  readonly keptRevision: number | null;
  /** The field's current revision, or null when it has none (not stored text). */
  readonly currentRevision: number | null;
}

/**
 * Whether a stored keep still lets `flag` through for a private print: the
 * flag may still be kept, and the field's words are exactly those the
 * parent kept. Public releases never ask: a keep never covers them.
 */
export function parentKeepCounts(flag: KeepableFlag, hold: HoldState | null, keep: StoredKeep): boolean {
  if (parentKeepRefusal(flag, hold) !== null) return false;
  return keep.keptRevision !== null && keep.currentRevision !== null && keep.keptRevision === keep.currentRevision;
}
