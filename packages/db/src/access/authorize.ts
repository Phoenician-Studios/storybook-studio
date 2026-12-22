import { decide, familyOf, isStaffView, type Action, type Actor, type DenyReason, type ResourceFor } from "@storybook-studio/policy";
import { auditLog } from "../schema";
import type { AccessContext } from "./context";
import { AccessDeniedError } from "./errors";

/** What a denial is about, for the audit log. IDs only. */
export interface Target {
  readonly type: string;
  readonly id: string | null;
}

/**
 * Ask the policy, and on a denial write an audit_log row and throw.
 * Pass `null` as the resource when it wasn't found: that is logged and
 * thrown the same way, so a caller can't tell "not yours" from "not there".
 *
 * Every data-access function calls this before it reads or writes anything
 * the actor asked for.
 */
export async function authorize<A extends Action>(
  ctx: AccessContext,
  action: A,
  resource: ResourceFor<A> | null,
  target: Target,
): Promise<void> {
  const decision = resource === null ? { allowed: false as const, reason: "not_found" as const } : decide(ctx.actor, action, resource);
  if (decision.allowed) return;

  const resourceFamilyId = resource === null ? null : (familyOf(resource)?.familyId ?? null);
  await recordDenial(ctx, action, decision.reason, target, resourceFamilyId);
  throw new AccessDeniedError(decision.reason);
}

/**
 * The audit row for a denial. It holds IDs, the action and the reason only:
 * never child content, PINs, tokens or personal information (CLAUDE.md).
 * The row is filed under the actor's family (a job's under the target
 * family; a staff member's under none); the target family's ID goes in the
 * metadata.
 */
async function recordDenial(
  ctx: AccessContext,
  action: Action,
  reason: DenyReason,
  target: Target,
  resourceFamilyId: string | null,
): Promise<void> {
  const { actorType, actorId, familyId } = auditActor(ctx.actor);
  await ctx.db.insert(auditLog).values({
    // A staff member's denial is never filed under the family (SS-110): the
    // family's parents may read those rows, and must not learn that staff
    // tried to look at their book. The family stays in the metadata.
    // The same for a staff member's god view (SS-190): the parent isn't told.
    familyId: ctx.actor.kind === "admin" || isStaffView(ctx.actor) ? null : (familyId ?? resourceFamilyId),
    actorType,
    actorId,
    action: "authz.denied",
    resourceType: target.type,
    resourceId: target.id,
    metadata: { attemptedAction: action, reason, resourceFamilyId },
  });
}

function auditActor(actor: Actor): {
  actorType: "parent" | "child" | "staff" | "system";
  actorId: string;
  familyId: string | null;
} {
  // A god view (SS-190) is the staff member, never the parent or child it shows.
  if ((actor.kind === "parent" || actor.kind === "child") && actor.staffView) {
    return { actorType: "staff", actorId: actor.staffView.staffId, familyId: null };
  }
  switch (actor.kind) {
    case "parent":
      return { actorType: "parent", actorId: actor.parentUserId, familyId: actor.familyId };
    case "child":
      return { actorType: "child", actorId: actor.childProfileId, familyId: actor.familyId };
    case "admin":
      return { actorType: "staff", actorId: actor.staffId, familyId: null };
    case "system":
      return { actorType: "system", actorId: `job:${actor.job}`, familyId: null };
    case "visitor":
      // Someone with a share link (SS-103): no account, so only the link's ID.
      return { actorType: "system", actorId: `share_link:${actor.shareLinkId}`, familyId: null };
  }
}
