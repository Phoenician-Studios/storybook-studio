// Server-side check of a Cloudflare Turnstile token (SS-45), for forms that
// don't go through Better Auth (whose captcha plugin checks sign-up, sign-in
// and staff sign-in the same way). One POST to Cloudflare's siteverify with
// the secret key and the token, nothing else: no IP address, no email.
// Fails closed: a network error, a timeout or an odd answer is "not verified".

const siteverifyUrl = "https://challenges.cloudflare.com/turnstile/v0/siteverify";
const timeoutMs = 10_000;

export interface TurnstileCheck {
  /** TURNSTILE_SECRET_KEY. Never log it. */
  readonly secretKey: string;
  /** The widget's token from the browser. Works once. */
  readonly token: unknown;
  /** Hostnames the token must have been issued for. Empty skips the hostname and action checks (Cloudflare's local test keys). */
  readonly allowedHostnames: readonly string[];
  /** The widget's `action` the token must carry, for example "waitlist". */
  readonly action: string;
  readonly fetch?: typeof fetch;
}

export type TurnstileResult = "verified" | "rejected" | "unavailable";

/**
 * "verified" only when Cloudflare says the token is good and, outside local
 * development, it was issued on our hostname for this form. "rejected": a
 * missing, used, expired or foreign token. "unavailable": Cloudflare couldn't
 * be reached or answered something else; the caller refuses the same way.
 */
export async function verifyTurnstile({ secretKey, token, allowedHostnames, action, fetch: fetchImpl = fetch }: TurnstileCheck): Promise<TurnstileResult> {
  if (typeof token !== "string" || token.length === 0 || token.length > 2048) return "rejected";
  let body: unknown;
  try {
    const response = await fetchImpl(siteverifyUrl, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ secret: secretKey, response: token }),
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!response.ok) return "unavailable";
    body = await response.json();
  } catch {
    return "unavailable";
  }
  if (typeof body !== "object" || body === null || !("success" in body)) return "unavailable";
  if (body.success !== true) return "rejected";
  if (allowedHostnames.length === 0) return "verified";
  const hostname = "hostname" in body ? body.hostname : undefined;
  const issuedFor = "action" in body ? body.action : undefined;
  if (typeof hostname !== "string" || !allowedHostnames.includes(hostname)) return "rejected";
  return issuedFor === action ? "verified" : "rejected";
}
