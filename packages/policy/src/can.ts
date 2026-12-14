import { isAction, type Action, type ResourceFor } from "./actions";
import type { Actor, SystemActor } from "./actors";
import { deny, type Decision } from "./decision";
import { relationTo, type Relation } from "./relation";
import { familyOf } from "./resources";
import { rules } from "./rules";

/**
 * The only actions each background job may take. A system actor is denied
 * everything else before any rule runs, so a new rule can't open family data
 * to a job by accident.
 */
export const systemJobActions: { readonly [J in SystemActor["job"]]: readonly Action[] } = {
  backup: ["database.backup"],
};

/**
 * Decide whether `actor` may do `action` on `resource`, and why not.
 *
 * Before the action's own rule, two checks apply to every action:
 * - A child, or a co-author, acts only while the family has verifiable
 *   parental consent (`vpc`) on record.
 * - A co-author acts only while the family's `co_authors` consent stands.
 *   Revoking it ends every invited adult's access at once.
 */
export function decide<A extends Action>(actor: Actor, action: A, resource: ResourceFor<A>): Decision {
  // Callers can be plain JavaScript or pass a string from a log; unknown actions are denied.
  if (!isAction(action)) return deny("unknown_action");
  if (actor.kind === "system" && !systemJobActions[actor.job].includes(action)) return deny("system_not_allowed");

  const relation = relationTo(actor, resource);
  const family = familyOf(resource);

  if (family !== null && (relation === "familyChild" || relation === "coAuthor")) {
    if (!family.consents.has("vpc")) return deny("consent_required");
    if (relation === "coAuthor" && !family.consents.has("co_authors")) return deny("consent_required");
  }

  const rule = rules[action] as (actor: Actor, resource: ResourceFor<A>, relation: Relation) => Decision;
  return rule(actor, resource, relation);
}

/** `true` if `actor` may do `action` on `resource`. Use `decide` when you need the reason. */
export function can<A extends Action>(actor: Actor, action: A, resource: ResourceFor<A>): boolean {
  return decide(actor, action, resource).allowed;
}
