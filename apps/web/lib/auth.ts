import { createParentAuth, getParentActor, parseParentAuthConfig, type Database, type ParentAuth } from "@storybook-studio/db/access";
import type { ParentActor } from "@storybook-studio/policy";
import { headers } from "next/headers";
import { getBindings } from "./bindings";
import { emailSenderFor } from "./email";
import { serverLog } from "./log";

// Parent auth for the web app (SS-60). Server code only. Builds Better Auth
// from this request's bindings and resolves the signed-in parent. Throws
// AuthNotConfiguredError when a setting is missing, so callers fail closed.

export async function getParentAuth(): Promise<{ auth: ParentAuth; db: Database }> {
  const bindings = await getBindings();
  const config = parseParentAuthConfig(bindings.authSettings, emailSenderFor(bindings.appEnv), (level, message) =>
    serverLog.log(level, "auth.better_auth", { message }),
  );
  return { auth: createParentAuth(bindings.db, config), db: bindings.db };
}

/**
 * The verified parent for this request, or null: not signed in, email not
 * verified, or auth not configured. Build the policy actor from this, never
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
