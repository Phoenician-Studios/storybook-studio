import { z } from "zod";
import { MediaNotConfiguredError } from "./errors";
import { isExportKey, isMediaKey } from "./keys";

// Signed media tokens (SS-32). A signed URL is `/media/<token>`; the Worker
// checks the token's HMAC and expiry, then streams the object from the
// private R2 bucket through its binding. No R2 S3 credentials are involved,
// and the bucket is never reachable directly.
//
// Tokens are issued only by the data-access functions in ./issue.ts, after
// authorize() has allowed asset.read or asset.upload. A token is a short-lived
// bearer capability for exactly one object and one operation.

/** How long a signed URL works. Minutes, not hours (SS-32 acceptance criteria). */
export const signedUrlTtlMs = 5 * 60 * 1000;

/** Longest TTL a token may carry, whatever the caller asks for. */
export const maxSignedUrlTtlMs = 10 * 60 * 1000;

/** Minimum signing key length, in bytes, once base64-decoded. */
const minKeyBytes = 32;

const tokenVersion = "v1";

/** WebCrypto's CryptoKey, named without relying on DOM or Workers lib types. */
export type SigningKey = Awaited<ReturnType<typeof crypto.subtle.importKey>>;

const payloadSchema = z.discriminatedUnion("op", [
  z.object({
    op: z.literal("get"),
    aid: z.uuid(),
    key: z.string().refine(isMediaKey),
    exp: z.number().int().positive(),
    /** A staff review grant (SS-107): serves an image moderation hides. Only `signReviewAssetDownload` sets it. */
    rv: z.literal(true).optional(),
    /** The share link (SS-103) the picture is shown through: served only while that link works. */
    sl: z.uuid().optional(),
  }),
  z.object({
    op: z.literal("put"),
    aid: z.uuid(),
    key: z.string().refine(isMediaKey),
    exp: z.number().int().positive(),
    ct: z.string().min(1).max(100),
    max: z.number().int().positive(),
  }),
  // A parent's download ZIP (SS-166): one data_export row and its object.
  z.object({
    op: z.literal("export"),
    eid: z.uuid(),
    key: z.string().refine(isExportKey),
    exp: z.number().int().positive(),
  }),
  // A parent's screen PDF of a book (SS-104): one book_pdf row and its object.
  z.object({
    op: z.literal("book_pdf"),
    pid: z.uuid(),
    key: z.string().refine(isExportKey),
    exp: z.number().int().positive(),
  }),
]);

/** What a token grants. IDs and limits only: no names or other personal information. */
export type MediaGrant = z.infer<typeof payloadSchema>;

/** Why a token was refused. For logs and tests only; the route answers 404 either way. */
export type TokenRejection = "malformed" | "bad_signature" | "expired";

export type VerifyResult = { readonly ok: true; readonly grant: MediaGrant } | { readonly ok: false; readonly reason: TokenRejection };

const encoder = new TextEncoder();
const decoder = new TextDecoder();

function toBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function fromBase64Url(value: string): Uint8Array<ArrayBuffer> | null {
  if (!/^[A-Za-z0-9_-]*$/.test(value)) return null;
  const padded = value.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (value.length % 4)) % 4);
  try {
    const binary = atob(padded);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
    return bytes;
  } catch {
    return null;
  }
}

function decodeKey(secret: string | undefined): Uint8Array<ArrayBuffer> {
  if (secret === undefined || secret.trim() === "") throw new MediaNotConfiguredError();
  let bytes: Uint8Array<ArrayBuffer>;
  try {
    const binary = atob(secret.trim());
    bytes = Uint8Array.from(binary, (c) => c.charCodeAt(0));
  } catch {
    throw new MediaNotConfiguredError();
  }
  if (bytes.length < minKeyBytes) throw new MediaNotConfiguredError();
  return bytes;
}

/**
 * The HMAC-SHA256 key for signing and verifying media tokens, from the
 * MEDIA_SIGNING_KEY secret (base64, at least 32 random bytes). Throws
 * MediaNotConfiguredError when it is missing or too short, so a Worker
 * without the secret serves nothing rather than something unsigned.
 */
export async function importSigningKey(secret: string | undefined): Promise<SigningKey> {
  const raw = decodeKey(secret);
  return crypto.subtle.importKey("raw", raw, { name: "HMAC", hash: "SHA-256" }, false, ["sign", "verify"]);
}

/** Sign a grant. `exp` must already be set by the caller (see ./issue.ts). */
export async function signGrant(key: SigningKey, grant: MediaGrant): Promise<string> {
  const body = toBase64Url(encoder.encode(JSON.stringify(grant)));
  const signed = `${tokenVersion}.${body}`;
  const signature = new Uint8Array(await crypto.subtle.sign("HMAC", key, encoder.encode(signed)));
  return `${signed}.${toBase64Url(signature)}`;
}

/**
 * Check a token's signature (constant time, via WebCrypto), then its shape,
 * then its expiry. A token whose expiry is further out than the maximum TTL
 * is refused too, so no code path can mint a long-lived URL.
 */
export async function verifyToken(key: SigningKey, token: string, now: number): Promise<VerifyResult> {
  const parts = token.split(".");
  if (parts.length !== 3 || parts[0] !== tokenVersion) return { ok: false, reason: "malformed" };
  const [, body = "", sig = ""] = parts;
  const signature = fromBase64Url(sig);
  const payloadBytes = fromBase64Url(body);
  if (signature === null || payloadBytes === null) return { ok: false, reason: "malformed" };

  const valid = await crypto.subtle.verify("HMAC", key, signature, encoder.encode(`${tokenVersion}.${body}`));
  if (!valid) return { ok: false, reason: "bad_signature" };

  let json: unknown;
  try {
    json = JSON.parse(decoder.decode(payloadBytes));
  } catch {
    return { ok: false, reason: "malformed" };
  }
  const parsed = payloadSchema.safeParse(json);
  if (!parsed.success) return { ok: false, reason: "malformed" };

  const { exp } = parsed.data;
  if (exp <= now || exp - now > maxSignedUrlTtlMs) return { ok: false, reason: "expired" };
  return { ok: true, grant: parsed.data };
}
