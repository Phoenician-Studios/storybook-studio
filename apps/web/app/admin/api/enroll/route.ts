import { completeStaffEnrollment, startStaffEnrollment, StaffAuthNotConfiguredError, StaffEnrollmentRefusedError } from "@storybook-studio/db/access";
import { z } from "zod";
import { errorName, serverLog } from "@/lib/log";
import { getStaffAuth } from "@/lib/staff/session";

// Staff enrollment (SS-171): the one-time link from the operator CLI opens
// /admin/enroll, which posts here. Step "start" returns the TOTP set-up for
// the authenticator app; step "complete" sets the password and the second
// factor together and returns the recovery codes, once. Same-origin only
// (the Origin header must be the app's own). Validated with zod; refusals
// are generic codes. Never logs the token, password, code or secret.

const body = z.discriminatedUnion("step", [
  z.strictObject({ step: z.literal("start"), token: z.string().max(64) }),
  z.strictObject({ step: z.literal("complete"), token: z.string().max(64), password: z.string().max(128), code: z.string().max(12) }),
]);

const noStore = { "cache-control": "no-store" };

function refuse(code: string, status = 400): Response {
  return Response.json({ code }, { status, headers: noStore });
}

export async function POST(request: Request): Promise<Response> {
  let staff;
  try {
    staff = await getStaffAuth();
  } catch (error) {
    if (error instanceof StaffAuthNotConfiguredError) {
      serverLog.log("error", "staff_auth.not_configured", { settings: error.missing.join(","), alert: true });
    } else {
      serverLog.log("error", "staff_auth.setup_failed", { error: errorName(error) });
    }
    return refuse("AUTH_UNAVAILABLE", 503);
  }
  if (request.headers.get("origin") !== staff.config.baseURL) return refuse("FORBIDDEN", 403);
  const parsed = body.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return refuse("INVALID_REQUEST");
  try {
    if (parsed.data.step === "start") {
      const setup = await startStaffEnrollment(staff.auth, staff.db, parsed.data.token);
      return Response.json(setup, { headers: noStore });
    }
    const { token, password, code } = parsed.data;
    const done = await completeStaffEnrollment(staff.auth, staff.db, { token, password, code }, staff.config.secret);
    serverLog.log("info", "staff_auth.enrolled", {});
    return Response.json(done, { headers: noStore });
  } catch (error) {
    if (error instanceof StaffEnrollmentRefusedError) return refuse(error.reason.toUpperCase());
    serverLog.log("error", "staff_auth.enroll_failed", { error: errorName(error) });
    return refuse("AUTH_ERROR", 500);
  }
}
