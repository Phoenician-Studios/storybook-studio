// Where the grown-up PIN screens may send the parent back to (SS-65). Only
// these internal paths, never a URL from the request, so the `next` field
// can't be used as an open redirect.

import { isTrimId, trimIds, type TrimId } from "@storybook-studio/book-layout";

// `?open=add` on the children page keeps the section with the PIN gate open (SS-225).
export const gatedPaths = ["/family", "/family/children", "/family/children?open=add", "/consent", "/settings/consent", "/settings/grown-up-pin", "/settings/privacy"] as const;

/** `?art=` on a book's print checks (SS-131): "1" adds the "Original art" spread, "0" leaves it out. */
export type OriginalArtParam = "0" | "1";

/**
 * A book's print checks (SS-173): `/books/<id>/preview`, with an opaque ID of
 * safe characters only, and optionally the print format being checked
 * (`?trim=<TrimId>`, SS-95) and the "Original art" choice being checked
 * (`art=0|1`, SS-131), so the PIN and "Keep it" flows come back to them.
 */
export type BookPreviewPath =
  | `/books/${string}/preview`
  | `/books/${string}/preview?trim=${TrimId}`
  | `/books/${string}/preview?art=${OriginalArtParam}`
  | `/books/${string}/preview?trim=${TrimId}&art=${OriginalArtParam}`;

/** A book's share links (SS-103): `/books/<id>/share`. */
export type BookSharePath = `/books/${string}/share`;

/** Deleting a book (SS-230): `/books/<id>/delete`. */
export type BookDeletePath = `/books/${string}/delete`;

/** One child's details page (SS-232): `/family/children/<id>`. */
export type ChildDetailsPath = `/family/children/${string}`;

export type GatedPath = (typeof gatedPaths)[number] | BookPreviewPath | BookSharePath | BookDeletePath | ChildDetailsPath;

const bookSharePath = /^\/books\/[A-Za-z0-9_-]{1,64}\/share$/;

/** The page of a book's share links, or null for an ID with unsafe characters. */
export function bookSharePathFor(bookId: string): BookSharePath | null {
  const path = `/books/${bookId}/share`;
  return bookSharePath.test(path) ? (path as BookSharePath) : null;
}

const bookDeletePath = /^\/books\/[A-Za-z0-9_-]{1,64}\/delete$/;

/** The page that deletes a book, or null for an ID with unsafe characters. */
export function bookDeletePathFor(bookId: string): BookDeletePath | null {
  const path = `/books/${bookId}/delete`;
  return bookDeletePath.test(path) ? (path as BookDeletePath) : null;
}

const childDetailsPath = /^\/family\/children\/[A-Za-z0-9_-]{1,64}$/;

/** A child's details page, or null for an ID with unsafe characters. */
export function childDetailsPathFor(childId: string): ChildDetailsPath | null {
  const path = `/family/children/${childId}`;
  return childDetailsPath.test(path) ? (path as ChildDetailsPath) : null;
}

const bookPreviewPath = new RegExp(`^/books/[A-Za-z0-9_-]{1,64}/preview(\\?(trim=(${trimIds.join("|")})(&art=[01])?|art=[01]))?$`);

const isOriginalArtParam = (value: unknown): value is OriginalArtParam => value === "0" || value === "1";

/** A book's print checks, keeping `trim` and `art` only when each is a valid value. */
export function bookPreviewPathFor(bookId: string, trim?: unknown, art?: unknown): BookPreviewPath | null {
  const query = [isTrimId(trim) ? `trim=${trim}` : null, isOriginalArtParam(art) ? `art=${art}` : null].filter((part) => part !== null);
  const path = `/books/${bookId}/preview${query.length > 0 ? `?${query.join("&")}` : ""}`;
  return bookPreviewPath.test(path) ? (path as BookPreviewPath) : null;
}

/** `path` with one more query parameter, whether or not it already has a query. */
export function withQueryParam(path: string, name: string, value: string): string {
  return `${path}${path.includes("?") ? "&" : "?"}${name}=${encodeURIComponent(value)}`;
}

export function isGatedPath(value: unknown): value is GatedPath {
  return typeof value === "string" && ((gatedPaths as readonly string[]).includes(value) || bookPreviewPath.test(value) || bookSharePath.test(value) || bookDeletePath.test(value) || childDetailsPath.test(value));
}

/** `value` if it is one of `gatedPaths`, else the fallback. */
export function safeNext(value: unknown, fallback: GatedPath = "/family"): GatedPath {
  return isGatedPath(value) ? value : fallback;
}
