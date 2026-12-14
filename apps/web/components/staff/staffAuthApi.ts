// Browser calls to the staff auth endpoints (SS-171), and plain-language
// messages for their answers. Never shows server details.

export type StaffAuthResult<T = unknown> =
  | { readonly ok: true; readonly data: T }
  | { readonly ok: false; readonly code: string; readonly message: string };

const messages: Record<string, string> = {
  INVALID_EMAIL_OR_PASSWORD: "That email and password don't match.",
  INVALID_CODE: "That code didn't work. Check the time on your device and try the newest code.",
  INVALID_TWO_FACTOR_COOKIE: "That sign-in took too long. Start again.",
  INVALID_BACKUP_CODE: "That recovery code didn't work. Each code works once.",
  TOO_MANY_ATTEMPTS_REQUEST_NEW_CODE: "Too many tries. Start the sign-in again.",
  STAFF_LOCKED_OUT: "Too many tries. Wait 15 minutes, then try again.",
  ACCOUNT_TEMPORARILY_LOCKED: "Too many tries. Wait 15 minutes, then try again.",
  RATE_LIMITED: "Too many tries. Wait a minute and try again.",
  MISSING_RESPONSE: "Please complete the security check.",
  VERIFICATION_FAILED: "The security check didn't go through. Please try again.",
  AUTH_UNAVAILABLE: "Staff sign-in isn't available right now.",
  INVALID_LINK: "This enrollment link doesn't work: it was used, it expired, or the account was reset. Ask an operator for a new one.",
  WEAK_PASSWORD: "Use a password of 15 to 128 characters.",
};

export function staffMessageFor(code: string): string {
  return messages[code] ?? "Something went wrong. Please try again.";
}

/** POST JSON to a staff endpoint under /admin/api. */
export async function postStaff<T>(path: string, body: Record<string, unknown>, captchaToken?: string): Promise<StaffAuthResult<T>> {
  let response: Response;
  try {
    response = await fetch(`/admin/api${path}`, {
      method: "POST",
      headers: { "content-type": "application/json", ...(captchaToken ? { "x-captcha-response": captchaToken } : {}) },
      body: JSON.stringify(body),
      credentials: "same-origin",
    });
  } catch {
    return { ok: false, code: "NETWORK", message: "We couldn't reach the server. Check your connection and try again." };
  }
  const parsed: unknown = await response.json().catch(() => ({}));
  if (response.ok) return { ok: true, data: parsed as T };
  const raw = (parsed as { code?: unknown }).code;
  const code = response.status === 429 && typeof raw !== "string" ? "RATE_LIMITED" : typeof raw === "string" ? raw : `HTTP_${response.status}`;
  return { ok: false, code, message: staffMessageFor(code) };
}
