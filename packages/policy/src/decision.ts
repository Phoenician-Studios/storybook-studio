/** Why a request was denied. Logged to audit_log; never shown to a child. */
export const denyReasons = [
  /** The actor is not in the resource's family and was not invited to it. */
  "outside_family",
  /** A child who is not a contributor on this book. */
  "not_a_contributor",
  /** A child on the book whose roles don't cover this part of a page (SS-87: writer for words, illustrator for pictures, editor for both). */
  "role_not_allowed",
  /** A child acting on another child's page, for what only the page's own child may do (SS-90: taking a grown-up's suggestion). */
  "not_your_page",
  /** Children can't do this (buy, share, publish, invite, message, manage the family...). */
  "child_not_allowed",
  /** Invited co-authors can't do this. */
  "co_author_not_allowed",
  /** Staff can't do this, or not outside a review. */
  "staff_not_allowed",
  /** Only staff may do this (legal holds, SS-167). */
  "staff_only",
  /**
   * A staff member viewing the app as a parent or child (SS-190) asked for
   * something other than reading: the god view is view-only.
   */
  "view_only",
  /** A background job asked for something outside its one job. */
  "system_not_allowed",
  /** Someone with a share link (SS-103) asked for something other than reading the shared copy. */
  "visitor_not_allowed",
  /** The shared copy is read through its share link only (SS-103). */
  "share_link_only",
  /** The share link has run out (SS-103). */
  "share_link_expired",
  /** The share link was turned off: by the parent, or with the consent (SS-103). */
  "share_link_revoked",
  /** Only the backup job may do this. */
  "system_only",
  /** The family hasn't granted (or has revoked) the consent this needs. */
  "consent_required",
  /** The family has consent on record, so its data must not be deleted for a withdrawal (SS-66). */
  "consent_granted",
  /** The parent approval gate: the grown-up PIN must be checked first. */
  "grown_up_pin_required",
  /** Messaging is closed (no direct chat with children; children message no one). */
  "messaging_not_allowed",
  /**
   * The family is on legal hold (SS-167): live editing of its books is closed
   * (SS-121). Logged only; the family is never told why.
   */
  "legal_hold",
  /** The resource doesn't exist. Logged like a denial so IDs can't be probed. */
  "not_found",
  /** An action the policy doesn't know. Denied by default. */
  "unknown_action",
] as const;

export type DenyReason = (typeof denyReasons)[number];

export type Decision = { readonly allowed: true } | { readonly allowed: false; readonly reason: DenyReason };

export const allow: Decision = Object.freeze({ allowed: true });

export function deny(reason: DenyReason): Decision {
  return { allowed: false, reason };
}
