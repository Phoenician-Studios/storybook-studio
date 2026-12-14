import { staffAuthBasePath, staffAuthPaths, StaffAuthNotConfiguredError } from "@storybook-studio/db/access";
import { errorName, serverLog } from "@/lib/log";
import { getStaffAuth } from "@/lib/staff/session";

// Better Auth's endpoints for staff (SS-171), under /admin/api/auth: the
// password step (Turnstile checked inside), the TOTP or recovery-code step,
// and sign-out. Nothing else is forwarded: no sign-up, no session listing,
// no way to change or turn off the second factor from the browser. Fails
// closed with a 503 when a setting is missing; never sends error details.
// On staging the whole host is behind Cloudflare Access (docs/staff-auth.md).

const forwarded = new Set<string>(staffAuthPaths.map((p) => `${staffAuthBasePath}${p}`));

const noStore = { "cache-control": "no-store" };

function unavailable(): Response {
  return Response.json({ code: "AUTH_UNAVAILABLE", message: "Staff sign-in isn't available right now." }, { status: 503, headers: noStore });
}

async function handle(request: Request): Promise<Response> {
  if (request.method !== "POST" || !forwarded.has(new URL(request.url).pathname)) {
    return Response.json({ code: "NOT_FOUND" }, { status: 404, headers: noStore });
  }
  let auth;
  try {
    ({ auth } = await getStaffAuth());
  } catch (error) {
    if (error instanceof StaffAuthNotConfiguredError) {
      serverLog.log("error", "staff_auth.not_configured", { settings: error.missing.join(","), alert: true });
      return unavailable();
    }
    serverLog.log("error", "staff_auth.setup_failed", { error: errorName(error) });
    return unavailable();
  }
  try {
    const response = await auth.handler(request);
    response.headers.set("cache-control", "no-store");
    return response;
  } catch (error) {
    serverLog.log("error", "staff_auth.handler_failed", { error: errorName(error) });
    return Response.json({ code: "AUTH_ERROR", message: "Something went wrong." }, { status: 500, headers: noStore });
  }
}

export const GET = handle;
export const POST = handle;
