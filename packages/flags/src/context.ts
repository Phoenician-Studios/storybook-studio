import { z } from "zod";

// The only context the flag provider ever sees (SS-36): kind "family", an
// opaque key and the environment. The key is an HMAC-SHA-256 of the family
// ID under a server secret (FLAG_CONTEXT_SECRET), so the provider can bucket
// a family consistently for a percentage rollout without learning its ID.
// Nothing else: no child, no name, email, IP or user agent. A child is never
// a flag context; their AI level isn't a flag.

export const flagEnvironments = ["local", "dev", "staging", "production"] as const;
export type FlagEnvironment = (typeof flagEnvironments)[number];

export interface FamilyFlagContext {
  readonly kind: "family";
  /** base64url HMAC-SHA-256 of the family ID. Never the raw ID. */
  readonly key: string;
  readonly environment: FlagEnvironment;
}

/** At least 32 characters (for example `openssl rand -base64 32`). */
export const flagContextSecretSchema = z.string().min(32).max(512);

const familyIdSchema = z.string().min(1).max(64);

function toBase64Url(bytes: ArrayBuffer): string {
  let binary = "";
  for (const byte of new Uint8Array(bytes)) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export type FamilyKeyer = (familyId: string) => Promise<string>;

/**
 * A function that turns a family ID into its opaque flag key. The secret's
 * key is imported once; the raw secret isn't kept. Throws on a short secret.
 */
export async function createFamilyKeyer(secret: string): Promise<FamilyKeyer> {
  const parsed = flagContextSecretSchema.parse(secret);
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(parsed), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return async (familyId) => {
    const id = familyIdSchema.parse(familyId);
    // Domain-separated, so this HMAC can't be reused as any other token.
    const mac = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(`flag-context:family:${id}`));
    return toBase64Url(mac);
  };
}

export function familyFlagContext(key: string, environment: FlagEnvironment): FamilyFlagContext {
  return { kind: "family", key, environment };
}
