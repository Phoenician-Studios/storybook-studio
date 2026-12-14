import type { ParentActor } from "@storybook-studio/policy";
import { eq } from "drizzle-orm";
import { parentUser } from "../../schema";
import type { Database } from "../db";
import type { ParentAuth } from "./parentAuth";

/**
 * The verified parent behind a request, as a policy actor, or null.
 *
 * Null when there is no valid session cookie, the session has expired, or the
 * parent hasn't verified their email (acceptance criterion: the account isn't
 * usable before that, checked here on the server as well as at sign-in).
 * The family ID comes from the database row, never from the request.
 * `grownUpPinVerified` is always false here: the grown-up PIN gate is a
 * separate, later check.
 */
export async function getParentActor(auth: ParentAuth, db: Database, headers: Headers): Promise<ParentActor | null> {
  const session = await auth.api.getSession({ headers });
  if (!session) return null;
  const [row] = await db
    .select({ id: parentUser.id, familyId: parentUser.familyId, emailVerified: parentUser.emailVerified })
    .from(parentUser)
    .where(eq(parentUser.id, session.user.id));
  if (!row || !row.emailVerified) return null;
  return { kind: "parent", parentUserId: row.id, familyId: row.familyId, grownUpPinVerified: false };
}
