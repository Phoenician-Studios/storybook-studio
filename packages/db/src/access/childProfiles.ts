import { asc, eq } from "drizzle-orm";
import { ageBands, childProfile } from "../schema";
import { authorize } from "./authorize";
import type { AccessContext } from "./context";
import { InvalidInputError } from "./errors";
import { loadFamilyScope } from "./loaders";

/** What callers get back about a child. Never the PIN hash. */
export interface ChildProfileView {
  readonly id: string;
  readonly familyId: string;
  readonly nickname: string;
  readonly ageBand: (typeof ageBands)[number];
  readonly avatar: string;
}

const viewColumns = {
  id: childProfile.id,
  familyId: childProfile.familyId,
  nickname: childProfile.nickname,
  ageBand: childProfile.ageBand,
  avatar: childProfile.avatar,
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
  readonly ageBand: (typeof ageBands)[number];
  /** The key of a preset avatar. Never a photo or an upload. */
  readonly avatar: string;
  /** The hash of the child's PIN or picture password, from the auth layer. Never the PIN itself. */
  readonly pinHash: string;
}

/**
 * Create a child profile. The policy refuses it until the family has
 * verifiable parental consent on record (CLAUDE.md), checked here on the server.
 */
export async function createChildProfile(
  ctx: AccessContext,
  familyId: string,
  input: NewChildProfile,
): Promise<ChildProfileView> {
  const family = await loadFamilyScope(ctx.db, familyId);
  await authorize(ctx, "childProfile.create", { type: "family", family }, { type: "family", id: familyId });

  const nickname = input.nickname.trim();
  if (nickname.length < 1 || nickname.length > 30) throw new InvalidInputError("nickname");
  if (!ageBands.includes(input.ageBand)) throw new InvalidInputError("ageBand");
  if (!/^[a-z0-9-]{1,40}$/.test(input.avatar)) throw new InvalidInputError("avatar");
  if (input.pinHash.length === 0) throw new InvalidInputError("pinHash");

  const [row] = await ctx.db
    .insert(childProfile)
    .values({ familyId, nickname, ageBand: input.ageBand, avatar: input.avatar, pinHash: input.pinHash })
    .returning(viewColumns);
  if (!row) throw new Error("Insert returned no row");
  return row;
}
