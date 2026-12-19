import { resolveStaffView, type StaffView } from "@storybook-studio/db/access";
import { cookies } from "next/headers";
import { cache } from "react";
import { getBindings } from "../bindings";
import { errorName, serverLog } from "../log";

// The god view (SS-190) for the web app. Server code only. A staff member
// viewing the app as a parent or child holds a third cookie, apart from the
// parent and staff session cookies: a random token for one row of
// staff_view_session. It is HTTP-only, SameSite=Strict, host-only and on
// every path (the parent and kid pages it shows are outside /admin, where
// the staff cookie never goes). It signs no one in: the data-access layer
// turns a live view into the parent or child actor with a staff-view mark,
// and the policy keeps that actor to reading. See docs/staff-view.md.

/** The view cookie's name for an environment: `__Secure-` outside local development. */
export function staffViewCookieName(appEnv: string): string {
  return appEnv === "local" ? `storybook-${appEnv}-staff-view` : `__Secure-storybook-${appEnv}-staff-view`;
}

/** The view cookie's attributes. No Max-Age: a browser session cookie; the view itself ends with the staff session. */
export function staffViewCookieOptions(appEnv: string) {
  return { httpOnly: true, sameSite: "strict" as const, secure: appEnv !== "local", path: "/" };
}

/** The view cookie's token on this request, or null. */
export async function staffViewToken(): Promise<string | null> {
  const { appEnv } = await getBindings();
  return (await cookies()).get(staffViewCookieName(appEnv))?.value ?? null;
}

/**
 * The live god view on this request, or null: no view cookie, the view ended
 * or its staff session did, or the bindings aren't there. Once per request.
 * Fails closed to null (then the request has no view, and the browser's own
 * parent session, if any, is used as usual).
 */
export const currentStaffView = cache(async (): Promise<StaffView | null> => {
  try {
    const token = await staffViewToken();
    if (token === null) return null;
    const { db } = await getBindings();
    return await resolveStaffView(db, token);
  } catch (error) {
    serverLog.log("warn", "staff_view.resolve_failed", { error: errorName(error) });
    return null;
  }
});
