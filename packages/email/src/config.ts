import { z } from "zod";
import { EmailConfigError } from "./errors";

// Reads the email settings from a Worker's env (SS-170). Two settings, both
// set with `wrangler secret put <NAME> --env <env>`, never committed:
//
// - PLUNK_SECRET_KEY: a Plunk secret key (`sk_…`) for this environment's
//   Plunk project. Never a public key (`pk_…`).
// - EMAIL_FROM: the sender address, on a domain verified in that Plunk
//   project (for example `hello@mail.<domain>`). Not secret, but kept beside
//   the key so the owner can turn email on without a code change.
//
// Both unset: email is off here (callers fail safe or fail closed, as
// today). One set without the other, or a malformed value: an
// EmailConfigError, so the misconfiguration alerts instead of passing as
// "not configured".

export interface EmailConfig {
  readonly provider: "plunk";
  readonly secretKey: string;
  readonly from: string;
}

/** The raw env values, as the Worker received them. */
export interface EmailSettings {
  readonly PLUNK_SECRET_KEY?: unknown;
  readonly EMAIL_FROM?: unknown;
}

const secretKey = z.string().regex(/^sk_[A-Za-z0-9_-]{8,200}$/);
const fromAddress = z.email().max(254);

function present(value: unknown): boolean {
  return typeof value === "string" ? value.trim() !== "" : value !== undefined && value !== null;
}

/** The email config, or undefined when email is off here. Throws EmailConfigError when it's half set or invalid. */
export function readEmailConfig(settings: EmailSettings): EmailConfig | undefined {
  const hasKey = present(settings.PLUNK_SECRET_KEY);
  const hasFrom = present(settings.EMAIL_FROM);
  if (!hasKey && !hasFrom) return undefined;
  if (!hasKey) throw new EmailConfigError("PLUNK_SECRET_KEY", "missing");
  if (!hasFrom) throw new EmailConfigError("EMAIL_FROM", "missing");
  const key = secretKey.safeParse(typeof settings.PLUNK_SECRET_KEY === "string" ? settings.PLUNK_SECRET_KEY.trim() : settings.PLUNK_SECRET_KEY);
  if (!key.success) throw new EmailConfigError("PLUNK_SECRET_KEY", "invalid");
  const from = fromAddress.safeParse(typeof settings.EMAIL_FROM === "string" ? settings.EMAIL_FROM.trim() : settings.EMAIL_FROM);
  if (!from.success) throw new EmailConfigError("EMAIL_FROM", "invalid");
  return { provider: "plunk", secretKey: key.data, from: from.data };
}
