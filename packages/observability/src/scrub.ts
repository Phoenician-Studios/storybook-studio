// Scrubbing for structured log fields (SS-35). Every log line written through
// this package passes through `scrubFields` first, so a careless call site
// can't put personal information, child content or a credential into
// Workers Logs.
//
// Two layers:
// 1. Keys. A field whose name says it holds personal information, content or
//    a secret (email, pin, token, nickname, text, address, url...) is replaced
//    with "[redacted]", whatever its value.
// 2. Values. In every remaining string, emails, bearer tokens, JWTs, long
//    opaque tokens, URLs and IP addresses are masked. UUIDs (our IDs) and
//    short words are kept, because logs need IDs to be useful.
//
// This is a safety net, not permission: callers still log IDs, counts, queue
// names and error class names only (CLAUDE.md).

export const REDACTED = "[redacted]";

/** A JSON value that is safe to write to a log line. */
export type ScrubbedValue = string | number | boolean | null | readonly ScrubbedValue[] | { readonly [key: string]: ScrubbedValue };

export type ScrubbedFields = { readonly [key: string]: ScrubbedValue };

/** Words in a field name that mean the value must never be logged. */
const sensitiveWords = new Set([
  "email",
  "mail",
  "password",
  "passcode",
  "passphrase",
  "pin",
  "token",
  "secret",
  "cookie",
  "cookies",
  "authorization",
  "auth",
  "credential",
  "credentials",
  "signature",
  "session",
  "phone",
  "address",
  "street",
  "city",
  "zip",
  "postcode",
  "postal",
  "ip",
  "nickname",
  "surname",
  "school",
  "location",
  "lat",
  "lng",
  "latitude",
  "longitude",
  "birthday",
  "dob",
  "text",
  "story",
  "content",
  "body",
  "message",
  "prompt",
  "transcript",
  "caption",
  "title",
  "answer",
  "answers",
  "comment",
  "url",
  "uri",
  "href",
  "query",
  "headers",
  "header",
  "payload",
  "card",
]);

/** "name" is personal unless it names one of these things. */
const harmlessNameOwners = new Set([
  "error",
  "event",
  "queue",
  "file",
  "class",
  "table",
  "rule",
  "job",
  "binding",
  "dataset",
  "route",
  "feature",
  "model",
  "bucket",
  "database",
  "worker",
  "action",
  "cron",
  "metric",
  "source",
]);

/** Split a field name into lowercase words: camelCase, snake_case, kebab-case, dots. */
export function keyWords(key: string): string[] {
  return key
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2")
    .split(/[^A-Za-z0-9]+/)
    .filter((w) => w.length > 0)
    .map((w) => w.toLowerCase());
}

/** True if a field with this name must never be logged. */
export function isSensitiveKey(key: string): boolean {
  const words = keyWords(key);
  if (words.some((w) => sensitiveWords.has(w))) return true;
  // Glued words such as "apikey", "accesstoken", "pinhash", "useremail".
  const glued = words.join("");
  if (/(email|password|passcode|token|secret|apikey|cookie|nickname|surname)/.test(glued)) return true;
  const nameAt = words.indexOf("name");
  if (nameAt === -1) return /(first|last|full|display|user)name/.test(glued);
  const owner = nameAt > 0 ? words[nameAt - 1] : undefined;
  return owner === undefined || !harmlessNameOwners.has(owner);
}

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const valuePatterns: readonly (readonly [RegExp, string])[] = [
  [/\bBearer\s+\S+/gi, "Bearer [token]"],
  [/\beyJ[\w-]+\.[\w-]+\.[\w-]+/g, "[token]"],
  [/\b[a-z][a-z0-9+.-]*:\/\/\S+/gi, "[url]"],
  [/[^\s@<>"']+@[^\s@<>"']+\.[^\s@<>"']+/g, "[email]"],
  [/\b(?:\d{1,3}\.){3}\d{1,3}\b/g, "[ip]"],
  [/\b(?:[0-9a-f]{1,4}:){4,7}[0-9a-f]{1,4}\b/gi, "[ip]"],
];

/** Long runs of token-like characters that aren't a UUID: keys, signatures, signed URL tokens. */
const opaqueRun = /[A-Za-z0-9_\-+/=]{32,}/g;

/** Strings longer than this are cut: a log line is not the place for prose. */
export const maxStringLength = 200;
const maxDepth = 4;
const maxArrayItems = 20;
const maxKeys = 50;

export function scrubString(value: string): string {
  let out = value;
  for (const [pattern, replacement] of valuePatterns) out = out.replace(pattern, replacement);
  out = out.replace(opaqueRun, (run) => (uuid.test(run) ? run : "[token]"));
  return out.length > maxStringLength ? `${out.slice(0, maxStringLength)}…` : out;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null) return false;
  const proto: unknown = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

/** The class name of a thrown value, never its message (messages can hold user input). */
export function errorName(error: unknown): string {
  if (error instanceof Error) return error.name === "Error" ? error.constructor.name : error.name;
  return typeof error;
}

export function scrubValue(value: unknown, depth = 0): ScrubbedValue {
  if (value === null || value === undefined) return null;
  if (typeof value === "string") return scrubString(value);
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value === "boolean") return value;
  if (typeof value === "bigint") return value.toString();
  if (value instanceof Error) return errorName(value);
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value.toISOString();
  if (depth >= maxDepth) return "[truncated]";
  if (Array.isArray(value)) return value.slice(0, maxArrayItems).map((item: unknown) => scrubValue(item, depth + 1));
  if (isPlainObject(value)) return scrubObject(value, depth + 1);
  // Requests, Responses, class instances, functions: never serialise them.
  return "[object]";
}

function scrubObject(fields: Record<string, unknown>, depth: number): ScrubbedFields {
  const out: Record<string, ScrubbedValue> = {};
  for (const key of Object.keys(fields).slice(0, maxKeys)) {
    out[key] = isSensitiveKey(key) ? REDACTED : scrubValue(fields[key], depth);
  }
  return out;
}

/** Scrub a log line's fields. Safe to call on anything, including hostile input. */
export function scrubFields(fields: Readonly<Record<string, unknown>>): ScrubbedFields {
  return scrubObject(fields, 0);
}
