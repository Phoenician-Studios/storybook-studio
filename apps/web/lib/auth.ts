import {
  createParentAuth,
  getSessionActors,
  listKidModeProfiles,
  parseGoogleSignIn,
  parseParentAuthConfig,
  type Database,
  type KidModeProfile,
  type KidModeState,
  type ParentAuth,
  type SessionActors,
} from "@storybook-studio/db/access";
import type { ChildActor, ParentActor } from "@storybook-studio/policy";
import { headers } from "next/headers";
import { cache } from "react";
import { getBindings } from "./bindings";
import { emailSenderFor } from "./email";
import { serverLog } from "./log";
import { currentStaffView } from "./staffView/session";

// Parent auth for the web app (SS-60). Server code only. Builds Better Auth
// from this request's bindings and resolves the signed-in parent. Throws
// AuthNotConfiguredError when a setting is missing, so callers fail closed.

/** Thrown by getParentAuth while a staff member's god view is live on this request (SS-190). */
export class StaffViewActiveError extends Error {
  override readonly name = "StaffViewActiveError";
  constructor() {
    super("A staff view is active");
  }
}

/**
 * Parent auth for this request. Refused (StaffViewActiveError) while a god
 * view is live (SS-190), so nothing that works from the parent session
 * cookie (kid mode, the grown-up PIN, sign-out, account deletion) runs during
 * a view: a view is view-only, and the browser's own parent session isn't the
 * account being viewed.
 */
export async function getParentAuth(): Promise<{ auth: ParentAuth; db: Database }> {
  if ((await currentStaffView()) !== null) throw new StaffViewActiveError();
  const bindings = await getBindings();
  const config = parseParentAuthConfig(bindings.authSettings, emailSenderFor(bindings.emailSettings), (level, message) =>
    serverLog.log(level, "auth.better_auth", { message }),
  );
  return { auth: createParentAuth(bindings.db, config), db: bindings.db };
}

/**
 * Who is acting on this request, verified once per page render (SS-236): the
 * layout and the page both ask, and each check is several D1 round trips.
 * React's `cache` lasts for one render only. In a server action or a route
 * handler it does nothing, so a change to the session is always seen.
 *
 * While a staff member's god view is live (SS-190), the viewed parent or
 * child with its staff-view mark (view-only in the policy). Fails closed to
 * signed out.
 */
const sessionActors = cache(async (): Promise<SessionActors> => {
  // Outside the try: headers() marks the route as dynamic, and Next.js must see that.
  const requestHeaders = await headers();
  const view = await currentStaffView();
  if (view !== null) {
    return {
      parent: view.parent,
      child: view.child,
      kidMode: view.viewing === "parent" ? { state: "parent" } : { state: "kid_mode", child: view.child },
    };
  }
  try {
    const { auth, db } = await getParentAuth();
    return await getSessionActors(auth, db, requestHeaders);
  } catch (error) {
    serverLog.log("warn", "auth.session_failed", { error: error instanceof Error ? error.name : "unknown" });
    return { parent: null, child: null, kidMode: { state: "signed_out" } };
  }
});

/**
 * The verified parent for this request, or null: not signed in, email not
 * verified, auth not configured, or the device is in kid mode (SS-64). Build the policy actor from this, never
 * from anything the client sends.
 *
 * While a staff member's god view is live (SS-190), the viewed parent with
 * its staff-view mark (view-only in the policy), or null while viewing a
 * child's kid screens.
 */
export async function currentParent(): Promise<ParentActor | null> {
  return (await sessionActors()).parent;
}

/** The Turnstile site key (public) for the sign-up and sign-in widgets, or undefined if unset. */
export async function turnstileSiteKey(): Promise<string | undefined> {
  return (await getBindings()).turnstileSiteKey;
}

/** Whether this environment offers "Continue with Google" (SS-213): only with a Google client configured. */
export async function googleSignInEnabled(): Promise<boolean> {
  return parseGoogleSignIn((await getBindings()).authSettings) !== undefined;
}

/**
 * Where this request's session stands (SS-64): signed out, a parent, or kid
 * mode with or without a child signed in. Fails closed to signed out.
 */
export async function currentKidMode(): Promise<KidModeState> {
  return (await sessionActors()).kidMode;
}

/**
 * The child signed in on this device under the parent's session, or null
 * (SS-64). Build a child's policy actor from this, never from anything the
 * client sends.
 */
export async function currentChild(): Promise<ChildActor | null> {
  return (await sessionActors()).child;
}

/** The family's children for the kid-mode picker on this device (SS-64): empty unless the session is in kid mode. */
export async function kidModeProfiles(): Promise<KidModeProfile[]> {
  const requestHeaders = await headers();
  // A god view (SS-190) has no picker: it shows one child, chosen on /admin/view-as.
  if ((await currentStaffView()) !== null) return [];
  try {
    const { auth, db } = await getParentAuth();
    return await listKidModeProfiles(auth, db, requestHeaders);
  } catch (error) {
    serverLog.log("warn", "auth.kid_mode_profiles_failed", { error: error instanceof Error ? error.name : "unknown" });
    return [];
  }
}
