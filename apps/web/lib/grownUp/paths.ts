// Where the grown-up PIN screens may send the parent back to (SS-65). Only
// these internal paths, never a URL from the request, so the `next` field
// can't be used as an open redirect.

export const gatedPaths = ["/family", "/family/children", "/consent", "/settings/consent", "/settings/grown-up-pin", "/settings/privacy"] as const;

export type GatedPath = (typeof gatedPaths)[number];

export function isGatedPath(value: unknown): value is GatedPath {
  return typeof value === "string" && (gatedPaths as readonly string[]).includes(value);
}

/** `value` if it is one of `gatedPaths`, else the fallback. */
export function safeNext(value: unknown, fallback: GatedPath = "/family"): GatedPath {
  return isGatedPath(value) ? value : fallback;
}
