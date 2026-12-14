// Browser calls to the parent auth endpoints (SS-60), and plain-language
// messages for their answers. Never shows server details.

export type AuthResult = { readonly ok: true } | { readonly ok: false; readonly code: string; readonly message: string };

interface ErrorBody {
  readonly code?: unknown;
}

const messages: Record<string, string> = {
  EMAIL_NOT_VERIFIED: "Please confirm your email first. We've just sent you a new link.",
  INVALID_EMAIL_OR_PASSWORD: "That email and password don't match. Please try again.",
  INVALID_EMAIL: "Please enter a valid email address.",
  PASSWORD_TOO_SHORT: "Please use a password of at least 12 characters.",
  PASSWORD_TOO_LONG: "Please use a password of at most 128 characters.",
  MISSING_RESPONSE: "Please complete the security check.",
  VERIFICATION_FAILED: "The security check didn't go through. Please try again.",
  RATE_LIMITED: "Too many tries. Please wait a minute and try again.",
  AUTH_UNAVAILABLE: "Sign-up and sign-in aren't available right now. Please try again later.",
};

const fallback = "Something went wrong. Please try again.";

export function messageFor(code: string): string {
  return messages[code] ?? fallback;
}

/** POST a JSON body to /api/auth/<path> with the Turnstile token. */
export async function postAuth(path: string, body: Record<string, unknown>, captchaToken: string): Promise<AuthResult> {
  let response: Response;
  try {
    response = await fetch(`/api/auth${path}`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-captcha-response": captchaToken },
      body: JSON.stringify(body),
      credentials: "same-origin",
    });
  } catch {
    return { ok: false, code: "NETWORK", message: "We couldn't reach Storybook Studio. Check your connection and try again." };
  }
  if (response.ok) return { ok: true };
  if (response.status === 429) return { ok: false, code: "RATE_LIMITED", message: messageFor("RATE_LIMITED") };
  const parsed: unknown = await response.json().catch(() => ({}));
  const code = typeof (parsed as ErrorBody).code === "string" ? String((parsed as ErrorBody).code) : `HTTP_${response.status}`;
  return { ok: false, code, message: messageFor(code) };
}
