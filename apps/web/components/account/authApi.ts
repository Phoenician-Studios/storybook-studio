// Browser calls to the parent auth endpoints (SS-60), and plain-language
// messages for their answers. Never shows server details.

// Google's own sign-in page. The browser goes there as a full page load; no
// Google script, frame or image is ever loaded into our pages.
const googleOrigin = "https://accounts.google.com";

export type AuthResult = { readonly ok: true; readonly body: unknown } | { readonly ok: false; readonly code: string; readonly message: string };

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

/** Why a Google sign-in came back without a session (`/sign-in?error=...`), in plain words. */
const googleErrors: Record<string, string> = {
  access_denied: "Google sign-in was cancelled.",
  account_not_linked: "You already have an account with this email and a password. Sign in with your password instead.",
  email_not_verified: "Google hasn't confirmed that email address. We've sent you a link to confirm it.",
};

/** The message for an error Google sign-in came back with. Unknown codes get a general one; the code itself is never shown. */
export function googleErrorFor(code: string): string {
  return Object.hasOwn(googleErrors, code) ? (googleErrors[code] ?? googleFallback) : googleFallback;
}

const googleFallback = "We couldn't sign you in with Google. Please try again.";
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
  if (response.ok) return { ok: true, body: await response.json().catch(() => null) };
  if (response.status === 429) return { ok: false, code: "RATE_LIMITED", message: messageFor("RATE_LIMITED") };
  const parsed: unknown = await response.json().catch(() => ({}));
  const code = typeof (parsed as ErrorBody).code === "string" ? String((parsed as ErrorBody).code) : `HTTP_${response.status}`;
  return { ok: false, code, message: messageFor(code) };
}

/**
 * Start "Continue with Google" (SS-213): the server checks the Turnstile
 * token and answers with Google's sign-in address. Afterwards Google sends
 * the parent to /kids/grown-up, which asks for the grown-up PIN if one is set
 * and otherwise passes them on to their family.
 */
export async function startGoogleSignIn(captchaToken: string): Promise<{ readonly ok: true; readonly url: string } | { readonly ok: false; readonly message: string }> {
  const result = await postAuth(
    "/sign-in/social",
    { provider: "google", callbackURL: "/kids/grown-up?from=google", newUserCallbackURL: "/family", errorCallbackURL: "/sign-in" },
    captchaToken,
  );
  if (!result.ok) return result;
  const url = (result.body as { readonly url?: unknown } | null)?.url;
  if (typeof url !== "string" || !URL.canParse(url) || new URL(url).origin !== googleOrigin) return { ok: false, message: googleFallback };
  return { ok: true, url };
}
