// Who is asking. The session layer builds an Actor from a verified session;
// never from anything the client sends (a family ID in a request body, say).

/**
 * A parent or guardian signed in with their own account, acting for
 * themselves. On their own family's resources they are the account holder.
 * On another family's book they count as a co-author, and only if that
 * family invited them (see `relationTo` in ./relation.ts).
 */
export interface ParentActor {
  readonly kind: "parent";
  readonly parentUserId: string;
  readonly familyId: string;
  /**
   * True only while the grown-up PIN has been checked recently in this
   * session (the parent approval gate). Publishing, sharing, inviting and
   * printing need it. The session layer decides how long it lasts.
   */
  readonly grownUpPinVerified: boolean;
  /** Set only while a staff member views the app as this parent (SS-190). See `StaffViewMark`. */
  readonly staffView?: StaffViewMark;
}

/**
 * A child profile, signed in by PIN or picture password under a parent's
 * session. A child acts only inside their own family.
 */
export interface ChildActor {
  readonly kind: "child";
  readonly childProfileId: string;
  readonly familyId: string;
  /** The parent whose session the child signed in under. */
  readonly parentUserId: string;
  /** Set only while a staff member views the child's screens (SS-190). See `StaffViewMark`. */
  readonly staffView?: StaffViewMark;
}

/**
 * The god view (SS-190): a staff member sees the app as a family's parent, or
 * as one of its children, without signing in as them. The session layer
 * builds the viewed parent or child actor from a staff view row and adds this
 * mark; it never comes from the parent's or child's own session.
 *
 * A marked actor is view-only: `decide` allows it only the read actions in
 * `staffViewActions` (./can.ts), as the person it views would be allowed
 * them, and never with the grown-up PIN. Every other action is denied
 * `view_only` before any rule runs.
 */
export interface StaffViewMark {
  /** The staff handle (`AdminActor.staffId`) of the person viewing. */
  readonly staffId: string;
  /** The `staff_view_session` row the view belongs to. */
  readonly viewId: string;
}

/** Internal staff: moderation review, print QA, support. */
export interface AdminActor {
  readonly kind: "admin";
  readonly staffId: string;
}

/**
 * A background job acting for the platform, not for a person (SS-35). Built
 * by the jobs Worker from its own cron trigger, never from a message, a
 * request or anything else a user can send. Each job may do only the actions
 * listed for it in `systemJobActions` (./can.ts); every other action is denied.
 */
export interface SystemActor {
  readonly kind: "system";
  /**
   * Which job: the nightly database backup (SS-35), the nightly retention
   * sweep (SS-66), the print renderer (SS-97, the print-render queue), or the
   * AI job runner (SS-83, the ai-jobs queue: Magic Polish).
   */
  readonly job: "backup" | "retention" | "print" | "ai";
}

/**
 * Someone holding a family share link (SS-103), with no account and no
 * session. Built only by the data-access layer, after the link's secret
 * matched a stored hash; never from an ID in a request. A visitor may do only
 * `visitorActions` (./can.ts), and only on the link they hold.
 */
export interface VisitorActor {
  readonly kind: "visitor";
  readonly shareLinkId: string;
}

export type Actor = ParentActor | ChildActor | AdminActor | SystemActor | VisitorActor;
