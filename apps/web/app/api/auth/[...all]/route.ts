import { authBasePath, AuthNotConfiguredError, getKidModeState } from "@storybook-studio/db/access";
import { getParentAuth } from "@/lib/auth";
import { errorName, serverLog } from "@/lib/log";

// Better Auth's endpoints for parents (SS-60): sign-up, sign-in, sign-out,
// session and email verification, under /api/auth. Turnstile, the origin
// check and email verification are enforced inside (packages/db/src/access/auth).
// Fails closed with a 503 when a setting is missing; never sends error details.
// While the session is in kid mode (SS-64), only sign-out answers: a child on
// the device can't read the parent's session details or change the account.

function unavailable(): Response {
  return Response.json(
    { code: "AUTH_UNAVAILABLE", message: "Sign-in isn't available right now." },
    { status: 503, headers: { "cache-control": "no-store" } },
  );
}

function lockedInKidMode(): Response {
  return Response.json(
    { code: "KID_MODE", message: "A grown-up needs to sign in again." },
    { status: 403, headers: { "cache-control": "no-store" } },
  );
}

async function handle(request: Request): Promise<Response> {
  let auth;
  let db;
  try {
    ({ auth, db } = await getParentAuth());
  } catch (error) {
    if (error instanceof AuthNotConfiguredError) {
      serverLog.log("error", "auth.not_configured", { settings: error.missing.join(","), alert: true });
      return unavailable();
    }
    serverLog.log("error", "auth.setup_failed", { error: errorName(error) });
    return unavailable();
  }
  try {
    const path = new URL(request.url).pathname;
    if (path !== `${authBasePath}/sign-out` && (await getKidModeState(auth, db, request.headers)).state === "kid_mode") {
      return lockedInKidMode();
    }
    const response = await auth.handler(request);
    response.headers.set("cache-control", "no-store");
    return response;
  } catch (error) {
    serverLog.log("error", "auth.handler_failed", { error: errorName(error) });
    return Response.json({ code: "AUTH_ERROR", message: "Something went wrong." }, { status: 500, headers: { "cache-control": "no-store" } });
  }
}

export const GET = handle;
export const POST = handle;
