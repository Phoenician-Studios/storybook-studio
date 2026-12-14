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
   * sweep (SS-66), or the print renderer (SS-97, the print-render queue).
   */
  readonly job: "backup" | "retention" | "print";
}

export type Actor = ParentActor | ChildActor | AdminActor | SystemActor;
