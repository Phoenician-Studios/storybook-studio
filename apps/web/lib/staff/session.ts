import type { AdminActor } from "@storybook-studio/policy";

// The one seam between the admin surface and staff sign-in (SS-110).
//
// There is no staff sign-in yet: SS-171 adds Better Auth staff accounts with
// an admin role, kept apart from parent accounts. Until it lands this returns
// null for every request, so every admin page answers 404 and every admin
// action refuses. SS-171 implements this function and nothing else changes.
//
// Rules for whoever implements it (SS-171):
// - Build the AdminActor only from a verified staff session with the admin
//   role. Never from a parent session, a child session, a header, a cookie
//   the client set, or anything in the request body or URL.
// - A parent or kid-mode session is never a staff session, and the other way
//   round (separate tables, cookie and secret).
// - On staging the admin surface is also behind the Cloudflare Access
//   application that covers the whole staging host (docs/environments.md).

/** The verified staff member for this request, or null. Always null until SS-171. */
export async function currentStaff(): Promise<AdminActor | null> {
  return null;
}
