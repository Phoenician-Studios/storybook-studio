import { z } from "zod";
import { appEnvs, type AppEnv } from "../auth/config";
import type { EmailSender } from "../auth/email";

/** What the waitlist needs. Built per request from the Worker's bindings. */
export interface WaitlistConfig {
  readonly appEnv: AppEnv;
  /** The app's origin. Links in the waitlist emails point here. */
  readonly baseURL: string;
  /** Turnstile secret key, the same one sign-up uses. `wrangler secret`, per environment. */
  readonly turnstileSecretKey: string;
  /** Hostnames a Turnstile token must have been issued for. Empty skips the check (local test keys). */
  readonly turnstileAllowedHostnames: readonly string[];
  readonly email: EmailSender;
}

/**
 * Thrown when the waitlist is switched off (`WAITLIST_OPEN` isn't "true") or
 * a setting it needs is missing or malformed. The form then stays closed and
 * the server action refuses: no address is stored that could never be
 * confirmed. `missing` holds setting names only, never values.
 */
export class WaitlistNotConfiguredError extends Error {
  override readonly name = "WaitlistNotConfiguredError";
  constructor(readonly missing: readonly string[]) {
    super(`The waitlist is not configured: ${missing.join(", ")}`);
  }
}

const rawSchema = z.object({
  APP_ENV: z.enum(appEnvs),
  APP_URL: z.url({ protocol: /^https?$/ }),
  TURNSTILE_SECRET_KEY: z.string().min(1),
  WAITLIST_OPEN: z.literal("true"),
});

/**
 * Validates the raw environment values at the boundary. Fails closed: every
 * setting must be present, `WAITLIST_OPEN` must be exactly "true", there must
 * be an email sender, and outside local development the app URL must be https.
 */
export function parseWaitlistConfig(raw: Readonly<Record<string, unknown>>, email: EmailSender | undefined): WaitlistConfig {
  const parsed = rawSchema.safeParse(raw);
  const missing = parsed.success ? [] : [...new Set(parsed.error.issues.map((issue) => String(issue.path[0] ?? "config")))];
  if (!email) missing.push("email sender");
  if (!parsed.success || !email) throw new WaitlistNotConfiguredError(missing);

  const { APP_ENV, APP_URL, TURNSTILE_SECRET_KEY } = parsed.data;
  const url = new URL(APP_URL);
  if (APP_ENV !== "local" && url.protocol !== "https:") throw new WaitlistNotConfiguredError(["APP_URL"]);
  return {
    appEnv: APP_ENV,
    baseURL: url.origin,
    turnstileSecretKey: TURNSTILE_SECRET_KEY,
    // Real widgets report the page's hostname; Cloudflare's local test keys don't.
    turnstileAllowedHostnames: APP_ENV === "local" ? [] : [url.hostname],
    email,
  };
}
