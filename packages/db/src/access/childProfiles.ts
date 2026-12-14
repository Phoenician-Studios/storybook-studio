import { and, asc, eq, sql } from "drizzle-orm";
import { ageBands, aiLevels, auditLog, childProfile } from "../schema";
import { authorize } from "./authorize";
import { childPinPattern, hashChildPin } from "./childPin";
import { isGranted } from "./consent/writes";
import type { AccessContext } from "./context";
import { AccessDeniedError, InvalidInputError } from "./errors";
import { matchesFamilyGrownUpPin } from "./grownUpPin";
import { loadFamilyScope } from "./loaders";

export type AgeBand = (typeof ageBands)[number];
export type AiLevel = (typeof aiLevels)[number];
export { ageBands, aiLevels };

/** The age band sets the mode (product plan §1): Junior for 5–8, Explorer for 9–12. */
export const childModes: Readonly<Record<AgeBand, "junior" | "explorer">> = { "5-8": "junior", "9-12": "explorer" };

export type ChildMode = (typeof childModes)[AgeBand];

/**
 * The default AI level for each age mode (SS-82; product plan §10 Q2,
 * decided: user decision, 2026-12-14, SS-174). Every new child starts at Off
 * in both Junior and Explorer mode; a profile created without a level gets
 * its mode's default. The parent can pick Light or Full at creation (adding a
 * child needs the grown-up PIN, SS-65) or raise it later with
 * `setChildAiLevel`. Full is included for every family: there is no plan or
 * payment check on any level. Null would mean no default (the parent must
 * pick). Never set a default above "off" without a product and legal
 * decision; existing profiles keep their stored level.
 */
export const defaultAiLevelByMode: Readonly<Record<ChildMode, AiLevel | null>> = { junior: "off", explorer: "off" };

/** The default AI level for a new child in `ageBand`, or null when the parent must choose. */
export function defaultAiLevelFor(ageBand: AgeBand, defaults: Readonly<Record<ChildMode, AiLevel | null>> = defaultAiLevelByMode): AiLevel | null {
  return defaults[childModes[ageBand]] ?? null;
}

/**
 * The preset avatars a parent picks from. An avatar is one of these keys,
 * never a photo or an upload (CLAUDE.md: no child photos).
 */
export const childAvatars = ["avatar-fox", "avatar-bear", "avatar-owl", "avatar-cat", "avatar-bunny", "avatar-frog"] as const;
export type ChildAvatar = (typeof childAvatars)[number];

/**
 * A first name or nickname: letters, with spaces, hyphens, apostrophes and
 * full stops between them. No digits or symbols, so an email address, phone
 * number or link can't be stored as a nickname (data minimization, §6).
 */
const nicknamePattern = /^\p{L}[\p{L}\p{M} '’.-]*$/u;

/** What callers get back about a child. Never the PIN hash. */
export interface ChildProfileView {
  readonly id: string;
  readonly familyId: string;
  readonly nickname: string;
  readonly ageBand: AgeBand;
  readonly avatar: string;
  /** The parent's AI setting for this child. Enforced on every AI endpoint by SS-82. */
  readonly aiLevel: AiLevel;
}

const viewColumns = {
  id: childProfile.id,
  familyId: childProfile.familyId,
  nickname: childProfile.nickname,
  ageBand: childProfile.ageBand,
  avatar: childProfile.avatar,
  aiLevel: childProfile.aiLevel,
};

export async function listChildProfiles(ctx: AccessContext, familyId: string): Promise<ChildProfileView[]> {
  const family = await loadFamilyScope(ctx.db, familyId);
  await authorize(ctx, "childProfile.list", { type: "family", family }, { type: "family", id: familyId });
  return ctx.db
    .select(viewColumns)
    .from(childProfile)
    .where(eq(childProfile.familyId, familyId))
    .orderBy(asc(childProfile.createdAt));
}

export async function getChildProfile(ctx: AccessContext, childProfileId: string): Promise<ChildProfileView> {
  const [row] = await ctx.db.select(viewColumns).from(childProfile).where(eq(childProfile.id, childProfileId));
  const resource = row
    ? ({ type: "childProfile", family: await loadFamilyScope(ctx.db, row.familyId), childProfileId } as const)
    : null;
  await authorize(ctx, "childProfile.read", resource, { type: "child_profile", id: childProfileId });
  if (!row) throw new Error("authorize() lets a missing profile through");
  return row;
}

export interface NewChildProfile {
  readonly nickname: string;
  readonly ageBand: AgeBand;
  /** One of `childAvatars`. Never a photo or an upload. */
  readonly avatar: string;
  /** The child's 4-digit PIN. Hashed here; only the hash is stored, and it is never returned or logged. */
  readonly pin: string;
  /**
   * The parent's explicit pick at creation (SS-63), behind the grown-up PIN.
   * Left out, the age mode's default applies (`defaultAiLevelByMode`: Off,
   * SS-174). The default is never read from the caller.
   */
  readonly aiLevel?: AiLevel | undefined;
}

/**
 * Create a child profile. The policy refuses it until the family has
 * verifiable parental consent on record (CLAUDE.md), checked here on the
 * server. The insert re-checks VPC in SQL when it runs, so a withdrawal that
 * lands between the check and the write still stops it. An audit_log row
 * (IDs only) is written with the profile.
 */
export async function createChildProfile(
  ctx: AccessContext,
  familyId: string,
  input: NewChildProfile,
): Promise<ChildProfileView> {
  const family = await loadFamilyScope(ctx.db, familyId);
  await authorize(ctx, "childProfile.create", { type: "family", family }, { type: "family", id: familyId });

  const nickname = input.nickname.normalize("NFC").trim().replace(/\s+/g, " ");
  if ([...nickname].length < 1 || nickname.length > 30 || !nicknamePattern.test(nickname)) throw new InvalidInputError("nickname");
  if (!ageBands.includes(input.ageBand)) throw new InvalidInputError("ageBand");
  if (!(childAvatars as readonly string[]).includes(input.avatar)) throw new InvalidInputError("avatar");
  const aiLevel = input.aiLevel ?? defaultAiLevelFor(input.ageBand);
  if (aiLevel === null || !aiLevels.includes(aiLevel)) throw new InvalidInputError("aiLevel");
  if (!childPinPattern.test(input.pin)) throw new InvalidInputError("pin");
  // A child's PIN must differ from the grown-up PIN (SS-65), or the child could open the approval gate.
  if (await matchesFamilyGrownUpPin(ctx.db, familyId, input.pin)) throw new InvalidInputError("pinMatchesGrownUpPin");

  const pinHash = await hashChildPin(input.pin);
  const id = crypto.randomUUID();
  const now = Date.now();
  const parentUserId = ctx.actor.kind === "parent" ? ctx.actor.parentUserId : null;
  const vpc = isGranted(familyId, "vpc");

  // insert().select() lists every column in schema order (schema/family.ts,
  // schema/safety.ts), so the SELECTs follow it. Both rows land only if the
  // family still has VPC when the batch runs.
  const profile = ctx.db.insert(childProfile).select(sql`
    SELECT ${id}, ${familyId}, ${nickname}, ${input.ageBand}, ${input.avatar}, ${pinHash}, ${aiLevel}, ${now}, ${now}
    WHERE ${vpc}`);
  const audit = ctx.db.insert(auditLog).select(sql`
    SELECT ${crypto.randomUUID()}, ${now}, ${familyId}, 'parent', ${parentUserId}, 'child_profile.created', 'child_profile', ${id},
      json_object('aiLevel', ${aiLevel})
    WHERE ${vpc}`);
  await ctx.db.batch([profile, audit]);

  const [row] = await ctx.db.select(viewColumns).from(childProfile).where(eq(childProfile.id, id));
  // VPC was withdrawn after authorize() and before the batch: nothing was written.
  if (!row) throw new AccessDeniedError("consent_required");
  return row;
}

/**
 * Change a child's AI level (Off / Light / Full) after creation (SS-65,
 * SS-82). The policy needs the grown-up PIN (`childProfile.setAiLevel`),
 * checked here on the server. Writes the new level and an audit_log row (IDs,
 * the new level and the previous one) together. The AI client reads the
 * level from D1 on every call (`getAiLevelForPage`), so a change applies to
 * the very next AI call.
 */
export async function setChildAiLevel(ctx: AccessContext, childProfileId: string, aiLevel: AiLevel): Promise<ChildProfileView> {
  const [row] = await ctx.db
    .select({ familyId: childProfile.familyId, aiLevel: childProfile.aiLevel })
    .from(childProfile)
    .where(eq(childProfile.id, childProfileId));
  const resource = row
    ? ({ type: "childProfile", family: await loadFamilyScope(ctx.db, row.familyId), childProfileId } as const)
    : null;
  await authorize(ctx, "childProfile.setAiLevel", resource, { type: "child_profile", id: childProfileId });
  if (!row) throw new Error("authorize() lets a missing profile through");
  if (!aiLevels.includes(aiLevel)) throw new InvalidInputError("aiLevel");

  const now = new Date();
  await ctx.db.batch([
    ctx.db
      .update(childProfile)
      .set({ aiLevel, updatedAt: now })
      .where(and(eq(childProfile.id, childProfileId), eq(childProfile.familyId, row.familyId))),
    ctx.db.insert(auditLog).values({
      familyId: row.familyId,
      actorType: "parent",
      actorId: ctx.actor.kind === "parent" ? ctx.actor.parentUserId : null,
      action: "child_profile.ai_level_changed",
      resourceType: "child_profile",
      resourceId: childProfileId,
      metadata: { aiLevel, previous: row.aiLevel },
    }),
  ]);
  const [updated] = await ctx.db.select(viewColumns).from(childProfile).where(eq(childProfile.id, childProfileId));
  if (!updated) throw new AccessDeniedError("not_found");
  return updated;
}
