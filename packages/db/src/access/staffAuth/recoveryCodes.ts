// Staff recovery codes (SS-171): one-time codes for when the authenticator
// app is lost. Shown once, at enrollment; stored only as keyed hashes
// (HMAC-SHA-256 with a key derived from STAFF_AUTH_SECRET), so a copy of the
// database alone can't be used to sign in or to guess codes offline.

/** How many codes enrollment issues. */
export const recoveryCodeCount = 10;

/** Prefix that marks a stored value as a hash, never a code. */
const hashPrefix = "h1:";

// Crockford base32 without I, L, O, U: easy to read back and type.
const alphabet = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";

/** 16 characters, 80 bits, shown as four groups: ABCD-EFGH-JKMN-PQRS. */
export function generateRecoveryCodes(count = recoveryCodeCount): string[] {
  return Array.from({ length: count }, () => {
    const bytes = crypto.getRandomValues(new Uint8Array(16));
    const chars = Array.from(bytes, (b) => alphabet[b % 32]).join("");
    return chars.match(/.{4}/g)?.join("-") ?? chars;
  });
}

/** Uppercase, without spaces or dashes, so "abcd efgh..." and "ABCD-EFGH-..." match. */
export function normalizeRecoveryCode(code: string): string {
  return code.toUpperCase().replace(/[\s-]/g, "");
}

async function hmacKey(secret: string): ReturnType<typeof crypto.subtle.importKey> {
  const material = new TextEncoder().encode(`storybook-staff-recovery-code:${secret}`);
  const digest = await crypto.subtle.digest("SHA-256", material);
  return crypto.subtle.importKey("raw", digest, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
}

function base64url(bytes: ArrayBuffer): string {
  return btoa(String.fromCharCode(...new Uint8Array(bytes)))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
}

/** The stored form of a recovery code: "h1:" and the base64url HMAC of the normalized code. */
export async function hashRecoveryCode(secret: string, code: string): Promise<string> {
  const mac = await crypto.subtle.sign("HMAC", await hmacKey(secret), new TextEncoder().encode(normalizeRecoveryCode(code)));
  return `${hashPrefix}${base64url(mac)}`;
}

export function isRecoveryCodeHash(value: string): boolean {
  return value.startsWith(hashPrefix);
}
