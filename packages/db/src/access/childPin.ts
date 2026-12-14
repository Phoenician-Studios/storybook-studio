// Child PIN hashing (SS-63). The parent sets a 4-digit PIN when creating a
// child profile; only a salted PBKDF2 hash is stored (`child_profile.pin_hash`),
// and the PIN itself never leaves the server request. Child sign-in, with
// rate-limited attempts and the picture password, comes with SS-64 and checks
// a PIN with `verifyChildPin`. Internal to the data-access modules.
//
// WebCrypto PBKDF2 works in Workers and Node. Workers caps PBKDF2 at 100,000
// iterations, so that is the cost used here.

const algorithm = "pbkdf2-sha256";
const iterations = 100_000;
const saltBytes = 16;
const hashBits = 256;

/** A child PIN: exactly 4 digits. */
export const childPinPattern = /^[0-9]{4}$/;

function toBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function fromBase64Url(value: string): Uint8Array<ArrayBuffer> {
  const binary = atob(value.replace(/-/g, "+").replace(/_/g, "/"));
  return Uint8Array.from(binary, (c) => c.charCodeAt(0));
}

async function derive(pin: string, salt: Uint8Array<ArrayBuffer>, rounds: number): Promise<Uint8Array> {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(pin), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt, iterations: rounds }, key, hashBits);
  return new Uint8Array(bits);
}

/** Hash a child PIN as `pbkdf2-sha256$<iterations>$<salt>$<hash>`, with a fresh random salt. */
export async function hashChildPin(pin: string): Promise<string> {
  const salt = crypto.getRandomValues(new Uint8Array(saltBytes));
  const hash = await derive(pin, salt, iterations);
  return `${algorithm}$${iterations}$${toBase64Url(salt)}$${toBase64Url(hash)}`;
}

/** Check a PIN against a stored hash, in constant time. False for any malformed hash. */
export async function verifyChildPin(pin: string, stored: string): Promise<boolean> {
  const [name, rounds, salt, expected] = stored.split("$");
  if (name !== algorithm || rounds === undefined || salt === undefined || expected === undefined) return false;
  const count = Number(rounds);
  if (!Number.isInteger(count) || count < 1 || count > iterations) return false;
  let saltBytesIn: Uint8Array<ArrayBuffer>;
  let want: Uint8Array;
  try {
    saltBytesIn = fromBase64Url(salt);
    want = fromBase64Url(expected);
  } catch {
    return false;
  }
  const actual = await derive(pin, saltBytesIn, count);
  if (actual.length !== want.length) return false;
  let diff = 0;
  for (let i = 0; i < actual.length; i += 1) diff |= (actual[i] ?? 0) ^ (want[i] ?? 0);
  return diff === 0;
}
