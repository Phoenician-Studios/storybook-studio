import { z } from "zod";
import type { EmailSender } from "./email";

/** The environments the app runs in (docs/environments.md). */
export const appEnvs = ["local", "dev", "staging", "production"] as const;
export type AppEnv = (typeof appEnvs)[number];

/** A Google OAuth client. Both values are Worker secrets, a different client per environment. */
export interface GoogleSignInConfig {
  readonly clientId: string;
  readonly clientSecret: string;
}

/** What parent auth needs. Built per request from the Worker's bindings. */
export interface ParentAuthConfig {
  readonly appEnv: AppEnv;
  /** The app's origin, for example https://app.example.test. Links in email point here. */
  readonly baseURL: string;
  /** Signs session cookies and tokens. `wrangler secret`, a different value per environment. */
  readonly secret: string;
  /** Turnstile secret key. `wrangler secret`, per environment. */
  readonly turnstileSecretKey: string;
  /** Hostnames a Turnstile token must have been issued for. Empty skips the check (local test keys). */
  readonly turnstileAllowedHostnames: readonly string[];
  readonly email: EmailSender;
  /** The Google OAuth client (SS-213). Absent: Google sign-in is off, and its endpoint is refused. */
  readonly google?: GoogleSignInConfig;
  /** Where Better Auth's warnings and errors go. The caller must scrub them. */
  readonly log?: (level: "warn" | "error", message: string) => void;
}

/**
 * Thrown when a setting parent auth needs is missing or malformed. Auth then
 * fails closed (the app answers 503) instead of running half-configured.
 * `missing` holds setting names only, never values.
 */
export class AuthNotConfiguredError extends Error {
  override readonly name = "AuthNotConfiguredError";
  constructor(readonly missing: readonly string[]) {
    super(`Parent auth is not configured: ${missing.join(", ")}`);
  }
}

const rawSchema = z.object({
  APP_ENV: z.enum(appEnvs),
  APP_URL: z.url({ protocol: /^https?$/ }),
  BETTER_AUTH_SECRET: z.string().min(32),
  TURNSTILE_SECRET_KEY: z.string().min(1),
});

const googleSchema = z.object({ GOOGLE_CLIENT_ID: z.string().min(1), GOOGLE_CLIENT_SECRET: z.string().min(1) });

/**
 * The Google OAuth client from the raw settings, or undefined when it isn't
 * fully set (SS-213). Optional: without it, email and password still work.
 */
export function parseGoogleSignIn(raw: Readonly<Record<string, unknown>>): GoogleSignInConfig | undefined {
  const parsed = googleSchema.safeParse(raw);
  if (!parsed.success) return undefined;
  return { clientId: parsed.data.GOOGLE_CLIENT_ID, clientSecret: parsed.data.GOOGLE_CLIENT_SECRET };
}

/**
 * Validates the raw environment values (vars and secrets) at the boundary.
 * Outside local development the app URL must be https.
 */
export function parseParentAuthConfig(
  raw: Readonly<Record<string, unknown>>,
  email: EmailSender | undefined,
  log?: ParentAuthConfig["log"],
): ParentAuthConfig {
  const parsed = rawSchema.safeParse(raw);
  const missing = parsed.success ? [] : [...new Set(parsed.error.issues.map((issue) => String(issue.path[0] ?? "config")))];
  if (!email) missing.push("email sender");
  if (!parsed.success || !email) throw new AuthNotConfiguredError(missing);

  const { APP_ENV, APP_URL, BETTER_AUTH_SECRET, TURNSTILE_SECRET_KEY } = parsed.data;
  const google = parseGoogleSignIn(raw);
  if (!google && (raw.GOOGLE_CLIENT_ID || raw.GOOGLE_CLIENT_SECRET)) {
    log?.("error", "Google sign-in is off: GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET must both be set");
  }
  const url = new URL(APP_URL);
  if (APP_ENV !== "local" && url.protocol !== "https:") throw new AuthNotConfiguredError(["APP_URL"]);
  return {
    appEnv: APP_ENV,
    baseURL: url.origin,
    secret: BETTER_AUTH_SECRET,
    turnstileSecretKey: TURNSTILE_SECRET_KEY,
    // Real widgets report the page's hostname; Cloudflare's local test keys don't.
    turnstileAllowedHostnames: APP_ENV === "local" ? [] : [url.hostname],
    email,
    ...(google ? { google } : {}),
    ...(log ? { log } : {}),
  };
}
