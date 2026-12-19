// Waitlist link tokens (SS-45). A token is `<entry id>.<secret>`: the row is
// found by its ID, then the SHA-256 of the secret is compared with the stored
// hash in constant time. Only the hash is stored; the secret exists in the
// email alone. Never log a token.

const idPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const secretPattern = /^[A-Za-z0-9_-]{43}$/;

export interface ParsedToken {
  readonly entryId: string;
  readonly secret: string;
}

/** 32 random bytes, base64url (43 characters). */
export function newSecret(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return btoa(String.fromCharCode(...bytes))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
}

export function formatToken(entryId: string, secret: string): string {
  return `${entryId}.${secret}`;
}

/** The two parts of a well-formed token, or null. Checks the shape only. */
export function parseToken(token: unknown): ParsedToken | null {
  if (typeof token !== "string" || token.length > 100) return null;
  const dot = token.indexOf(".");
  if (dot < 0) return null;
  const entryId = token.slice(0, dot);
  const secret = token.slice(dot + 1);
  if (!idPattern.test(entryId) || !secretPattern.test(secret)) return null;
  return { entryId, secret };
}

/** SHA-256 hex of a token's secret, as stored. */
export async function hashSecret(secret: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(secret));
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}

/** Compares two hex hashes without stopping at the first difference. A missing stored hash never matches. */
export function hashesMatch(stored: string | null | undefined, given: string): boolean {
  // Always walk the full length of `given`, also when nothing is stored.
  const other = typeof stored === "string" && stored.length === given.length ? stored : "0".repeat(given.length);
  let difference = typeof stored === "string" && stored.length === given.length ? 0 : 1;
  for (let i = 0; i < given.length; i++) difference |= given.charCodeAt(i) ^ other.charCodeAt(i);
  return difference === 0;
}
