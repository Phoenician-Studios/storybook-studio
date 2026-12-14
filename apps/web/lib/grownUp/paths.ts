// Where the grown-up PIN screens may send the parent back to (SS-65). Only
// these internal paths, never a URL from the request, so the `next` field
// can't be used as an open redirect.

export const gatedPaths = ["/family", "/family/children", "/consent", "/settings/consent", "/settings/grown-up-pin", "/settings/privacy"] as const;

/** A book's print checks (SS-173): `/books/<id>/preview`, with an opaque ID of safe characters only. */
export type BookPreviewPath = `/books/${string}/preview`;

export type GatedPath = (typeof gatedPaths)[number] | BookPreviewPath;

const bookPreviewPath = /^\/books\/[A-Za-z0-9_-]{1,64}\/preview$/;

export function bookPreviewPathFor(bookId: string): BookPreviewPath | null {
  const path = `/books/${bookId}/preview`;
  return bookPreviewPath.test(path) ? (path as BookPreviewPath) : null;
}

export function isGatedPath(value: unknown): value is GatedPath {
  return typeof value === "string" && ((gatedPaths as readonly string[]).includes(value) || bookPreviewPath.test(value));
}

/** `value` if it is one of `gatedPaths`, else the fallback. */
export function safeNext(value: unknown, fallback: GatedPath = "/family"): GatedPath {
  return isGatedPath(value) ? value : fallback;
}
