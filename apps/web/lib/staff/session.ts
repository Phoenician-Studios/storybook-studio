import {
  createStaffAuth,
  getStaffActor,
  getStaffSession,
  parseStaffAuthConfig,
  type Database,
  type StaffAuth,
  type StaffAuthConfig,
  type StaffSessionView,
} from "@storybook-studio/db/access";
import type { AdminActor } from "@storybook-studio/policy";
import { headers } from "next/headers";
import { getBindings } from "../bindings";
import { errorName, serverLog } from "../log";

// Staff auth for the web app (SS-171). Server code only. Builds the staff
// Better Auth instance from this request's bindings, apart from parent auth
// (lib/auth.ts): its own secret, cookie and tables. Throws
// StaffAuthNotConfiguredError when a setting is missing, so callers fail
// closed. The admin surface (/admin) is also behind Cloudflare Access on
// staging (docs/staff-auth.md).

export async function getStaffAuth(): Promise<{ auth: StaffAuth; db: Database; config: StaffAuthConfig }> {
  const bindings = await getBindings();
  const config = parseStaffAuthConfig(bindings.staffAuthSettings, (level, message) => serverLog.log(level, "staff_auth.better_auth", { message }));
  return { auth: createStaffAuth(bindings.db, config), db: bindings.db, config };
}

/**
 * The verified staff member for this request, as an AdminActor, or null: no
 * staff session, the session expired, the account isn't an enrolled admin or
 * is disabled, or staff auth isn't configured. A parent or kid-mode session
 * is always null here. Build the staff actor from this, never from anything
 * the client sends.
 */
export async function currentStaff(): Promise<AdminActor | null> {
  const requestHeaders = await headers();
  try {
    const { auth, db } = await getStaffAuth();
    return await getStaffActor(auth, db, requestHeaders);
  } catch (error) {
    serverLog.log("warn", "staff_auth.current_staff_failed", { error: errorName(error) });
    return null;
  }
}

/** The signed-in staff member's session, for the account page. Null as for currentStaff. */
export async function currentStaffSession(): Promise<StaffSessionView | null> {
  const requestHeaders = await headers();
  try {
    const { auth, db } = await getStaffAuth();
    return await getStaffSession(auth, db, requestHeaders);
  } catch (error) {
    serverLog.log("warn", "staff_auth.current_staff_failed", { error: errorName(error) });
    return null;
  }
}
