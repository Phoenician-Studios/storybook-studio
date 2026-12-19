import { isAction, type Action, type ResourceFor } from "./actions";
import type { Actor, SystemActor } from "./actors";
import { deny, type Decision } from "./decision";
import { separateConsentsFor } from "./disclosures";
import { relationTo, type Relation } from "./relation";
import { familyOf } from "./resources";
import { rules } from "./rules";

/**
 * The only actions each background job may take. A system actor is denied
 * everything else before any rule runs, so a new rule can't open family data
 * to a job by accident.
 */
/**
 * Actions that collect, change or pass on child data (SS-61). Each one needs
 * verifiable parental consent (`vpc`) on the resource's family for every
 * actor, the family's own parents included, so nothing about a child is
 * stored or processed before consent, and revoking consent halts it. Reading,
 * listing and deleting stay open to the family's parents: they must be able
 * to review and delete their child's data at any time (COPPA).
 */
export const childDataActions: readonly Action[] = [
  "childProfile.create",
  "childProfile.update",
  "childProfile.signIn",
  "book.create",
  "book.update",
  "book.submitForReview",
  "book.passTurn",
  "book.approve",
  "book.downloadPdf",
  "book.createShareLink",
  "book.publishToGallery",
  "book.inviteCoAuthor",
  "book.addContributor",
  "page.create",
  "page.update",
  "page.write",
  "page.illustrate",
  "page.reassignCredit",
  "page.dictate",
  "page.scribe",
  "suggestion.create",
  "suggestion.decide",
  "aiQuota.consume",
  "aiAccess.read",
  "page.useParentWritingHelp",
  "aiUse.record",
  "aiModeration.flag",
  "asset.moderate",
  "storyText.flag",
  "storyText.keepForPrivatePrint",
  "aiVersion.save",
  "aiVersion.choose",
  "aiVersion.keepOriginal",
  "asset.upload",
  "character.list",
  "character.create",
  "order.create",
  "printJob.render",
  "bookRoom.join",
  "bookRoom.edit",
];

export const systemJobActions: { readonly [J in SystemActor["job"]]: readonly Action[] } = {
  backup: ["database.backup"],
  print: ["printJob.render"],
  retention: [
    "media.purge",
    "childData.remindWithdrawn",
    "childData.purgeWithdrawn",
    "aiQuota.purgeExpired",
    "retention.purgeFamilyData",
    "retention.warnFamily",
    "retention.purgeNarration",
    "retention.purgeSessions",
    "retention.purgeStaffAuth",
    "retention.deleteAccount",
    "retention.purgeClosedAccount",
    "legalHold.expire",
    "legalHold.purgeRecords",
    "retention.purgeDataExports",
    "retention.purgeBookPdfs",
    "retention.deleteEmailContacts",
    "bookRoom.purge",
  ],
};

/**
 * Decide whether `actor` may do `action` on `resource`, and why not.
 *
 * Before the action's own rule, two checks apply to every action:
 * - A child, or a co-author, acts only while the family has verifiable
 *   parental consent (`vpc`) on record.
 * - A co-author acts only while the family's `co_authors` consent stands.
 *   Revoking it ends every invited adult's access at once.
 * After the rule allows it, a child-data action (`childDataActions`) still
 * needs `vpc` on the resource's family, whoever asks, and an action listed
 * in the integral/separate-consent table (./disclosures.ts) needs that row's
 * separate consent. Applying these last means they never change the reason
 * for a request the rule already denies.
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
  const decision = rule(actor, resource, relation);
  if (decision.allowed && family !== null && childDataActions.includes(action) && !family.consents.has("vpc")) {
    return deny("consent_required");
  }
  if (decision.allowed && family !== null && separateConsentsFor(action).some((purpose) => !family.consents.has(purpose))) {
    return deny("consent_required");
  }
  return decision;
}

/** `true` if `actor` may do `action` on `resource`. Use `decide` when you need the reason. */
export function can<A extends Action>(actor: Actor, action: A, resource: ResourceFor<A>): boolean {
  return decide(actor, action, resource).allowed;
}
