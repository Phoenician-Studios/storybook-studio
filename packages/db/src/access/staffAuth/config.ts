import { z } from "zod";
import { appEnvs, type AppEnv } from "../auth/config";

/** What staff auth needs (SS-171). Built per request from the Worker's bindings. */
export interface StaffAuthConfig {
  readonly appEnv: AppEnv;
  /** The app's origin. Staff pages live under /admin on it. */
  readonly baseURL: string;
  /**
   * STAFF_AUTH_SECRET: signs staff session cookies and encrypts TOTP secrets;
   * also keys the recovery-code hashes. `wrangler secret`, per environment,
   * never the parent BETTER_AUTH_SECRET.
   */
  readonly secret: string;
  /** Turnstile secret key (the same widget as parent sign-in: same hostname). */
  readonly turnstileSecretKey: string;
  /** Hostnames a Turnstile token must have been issued for. Empty skips the check (local test keys). */
  readonly turnstileAllowedHostnames: readonly string[];
  /** Where Better Auth's warnings and errors go. The caller must scrub them. */
  readonly log?: (level: "warn" | "error", message: string) => void;
}

/**
 * Thrown when a setting staff auth needs is missing or malformed. Staff auth
 * then fails closed (503). `missing` holds setting names only, never values.
 */
export class StaffAuthNotConfiguredError extends Error {
  override readonly name = "StaffAuthNotConfiguredError";
  constructor(readonly missing: readonly string[]) {
    super(`Staff auth is not configured: ${missing.join(", ")}`);
  }
}

const rawSchema = z.object({
  APP_ENV: z.enum(appEnvs),
  APP_URL: z.url({ protocol: /^https?$/ }),
  STAFF_AUTH_SECRET: z.string().min(32),
  TURNSTILE_SECRET_KEY: z.string().min(1),
});

/**
 * Validates the raw environment values at the boundary. Outside local
 * development the app URL must be https. The staff secret must differ from
 * the parent one (`BETTER_AUTH_SECRET`), so neither cookie can be forged
 * with the other's key.
 */
export function parseStaffAuthConfig(raw: Readonly<Record<string, unknown>>, log?: StaffAuthConfig["log"]): StaffAuthConfig {
  const parsed = rawSchema.safeParse(raw);
  if (!parsed.success) {
    throw new StaffAuthNotConfiguredError([...new Set(parsed.error.issues.map((issue) => String(issue.path[0] ?? "config")))]);
  }
  const { APP_ENV, APP_URL, STAFF_AUTH_SECRET, TURNSTILE_SECRET_KEY } = parsed.data;
  if (STAFF_AUTH_SECRET === raw.BETTER_AUTH_SECRET) throw new StaffAuthNotConfiguredError(["STAFF_AUTH_SECRET"]);
  const url = new URL(APP_URL);
  if (APP_ENV !== "local" && url.protocol !== "https:") throw new StaffAuthNotConfiguredError(["APP_URL"]);
  return {
    appEnv: APP_ENV,
    baseURL: url.origin,
    secret: STAFF_AUTH_SECRET,
    turnstileSecretKey: TURNSTILE_SECRET_KEY,
    turnstileAllowedHostnames: APP_ENV === "local" ? [] : [url.hostname],
    ...(log ? { log } : {}),
  };
}
