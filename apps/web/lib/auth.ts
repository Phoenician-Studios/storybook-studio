import {
  createParentAuth,
  getChildActor,
  getKidModeState,
  getParentActor,
  listKidModeProfiles,
  parseParentAuthConfig,
  type Database,
  type KidModeProfile,
  type KidModeState,
  type ParentAuth,
} from "@storybook-studio/db/access";
import type { ChildActor, ParentActor } from "@storybook-studio/policy";
import { headers } from "next/headers";
import { getBindings } from "./bindings";
import { emailSenderFor } from "./email";
import { serverLog } from "./log";

// Parent auth for the web app (SS-60). Server code only. Builds Better Auth
// from this request's bindings and resolves the signed-in parent. Throws
// AuthNotConfiguredError when a setting is missing, so callers fail closed.

export async function getParentAuth(): Promise<{ auth: ParentAuth; db: Database }> {
  const bindings = await getBindings();
  const config = parseParentAuthConfig(bindings.authSettings, emailSenderFor(bindings.emailSettings), (level, message) =>
    serverLog.log(level, "auth.better_auth", { message }),
  );
  return { auth: createParentAuth(bindings.db, config), db: bindings.db };
}

/**
 * The verified parent for this request, or null: not signed in, email not
 * verified, auth not configured, or the device is in kid mode (SS-64). Build the policy actor from this, never
 * from anything the client sends.
 */
export async function currentParent(): Promise<ParentActor | null> {
  // Outside the try: headers() marks the route as dynamic, and Next.js must see that.
  const requestHeaders = await headers();
  try {
    const { auth, db } = await getParentAuth();
    return await getParentActor(auth, db, requestHeaders);
  } catch (error) {
    serverLog.log("warn", "auth.current_parent_failed", { error: error instanceof Error ? error.name : "unknown" });
    return null;
  }
}

/** The Turnstile site key (public) for the sign-up and sign-in widgets, or undefined if unset. */
export async function turnstileSiteKey(): Promise<string | undefined> {
  return (await getBindings()).turnstileSiteKey;
}

/**
 * Where this request's session stands (SS-64): signed out, a parent, or kid
 * mode with or without a child signed in. Fails closed to signed out.
 */
export async function currentKidMode(): Promise<KidModeState> {
  const requestHeaders = await headers();
  try {
    const { auth, db } = await getParentAuth();
    return await getKidModeState(auth, db, requestHeaders);
  } catch (error) {
    serverLog.log("warn", "auth.kid_mode_failed", { error: error instanceof Error ? error.name : "unknown" });
    return { state: "signed_out" };
  }
}

/**
 * The child signed in on this device under the parent's session, or null
 * (SS-64). Build a child's policy actor from this, never from anything the
 * client sends.
 */
export async function currentChild(): Promise<ChildActor | null> {
  const requestHeaders = await headers();
  try {
    const { auth, db } = await getParentAuth();
    return await getChildActor(auth, db, requestHeaders);
  } catch (error) {
    serverLog.log("warn", "auth.current_child_failed", { error: error instanceof Error ? error.name : "unknown" });
    return null;
  }
}

/** The family's children for the kid-mode picker on this device (SS-64): empty unless the session is in kid mode. */
export async function kidModeProfiles(): Promise<KidModeProfile[]> {
  const requestHeaders = await headers();
  try {
    const { auth, db } = await getParentAuth();
    return await listKidModeProfiles(auth, db, requestHeaders);
  } catch (error) {
    serverLog.log("warn", "auth.kid_mode_profiles_failed", { error: error instanceof Error ? error.name : "unknown" });
    return [];
  }
}
