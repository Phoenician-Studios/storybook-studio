// Where the grown-up PIN screens may send the parent back to (SS-65). Only
// these internal paths, never a URL from the request, so the `next` field
// can't be used as an open redirect.

import { isTrimId, trimIds, type TrimId } from "@storybook-studio/book-layout";

export const gatedPaths = ["/family", "/family/children", "/consent", "/settings/consent", "/settings/grown-up-pin", "/settings/privacy"] as const;

/**
 * A book's print checks (SS-173): `/books/<id>/preview`, with an opaque ID of
 * safe characters only, and optionally the print format being checked
 * (`?trim=<TrimId>`, SS-95), so the PIN and "Keep it" flows come back to it.
 */
export type BookPreviewPath = `/books/${string}/preview` | `/books/${string}/preview?trim=${TrimId}`;

export type GatedPath = (typeof gatedPaths)[number] | BookPreviewPath;

const bookPreviewPath = new RegExp(`^/books/[A-Za-z0-9_-]{1,64}/preview(\\?trim=(${trimIds.join("|")}))?$`);

export function bookPreviewPathFor(bookId: string, trim?: unknown): BookPreviewPath | null {
  const path = isTrimId(trim) ? `/books/${bookId}/preview?trim=${trim}` : `/books/${bookId}/preview`;
  return bookPreviewPath.test(path) ? (path as BookPreviewPath) : null;
}

/** `path` with one more query parameter, whether or not it already has a query. */
export function withQueryParam(path: string, name: string, value: string): string {
  return `${path}${path.includes("?") ? "&" : "?"}${name}=${encodeURIComponent(value)}`;
}

export function isGatedPath(value: unknown): value is GatedPath {
  return typeof value === "string" && ((gatedPaths as readonly string[]).includes(value) || bookPreviewPath.test(value));
}

/** `value` if it is one of `gatedPaths`, else the fallback. */
export function safeNext(value: unknown, fallback: GatedPath = "/family"): GatedPath {
  return isGatedPath(value) ? value : fallback;
}
