import type { assetKinds } from "../../schema";

// R2 object keys (SS-32). A key is a fixed prefix and a random UUID, nothing
// else: no family, child or book IDs, nicknames, file names or dates, so a
// key that turns up in a log or a URL says nothing about anyone.
//
// Raw uploads (photos or scans of paper drawings, kind "upload") go under
// `raw/`. They are deleted once processed (SS-74), and an R2 lifecycle rule
// on every bucket deletes anything left under `raw/` after one day as a
// backstop (docs/media-storage.md). Everything else goes under `media/`.

export type AssetKind = (typeof assetKinds)[number];

export const rawPrefix = "raw/";
export const mediaPrefix = "media/";

const keyPattern = /^(raw|media)\/[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

/** A fresh object key for an asset of this kind. */
export function newMediaKey(kind: AssetKind): string {
  const prefix = kind === "upload" ? rawPrefix : mediaPrefix;
  return `${prefix}${crypto.randomUUID()}`;
}

/** True for a key this module could have made. Anything else is refused. */
export function isMediaKey(value: string): boolean {
  return keyPattern.test(value);
}

// Parents' download ZIPs (SS-166) and screen PDFs of books (SS-104) go under `export/`, apart from book media,
// so an asset token can never name one, and so an R2 lifecycle rule can
// delete anything left there after a day as a backstop (docs/media-storage.md).
export const exportPrefix = "export/";

const exportKeyPattern = /^export\/[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

/** A fresh object key for a download ZIP or a book's screen PDF. */
export function newExportKey(): string {
  return `${exportPrefix}${crypto.randomUUID()}`;
}

/** True for a download-ZIP key `newExportKey` could have made. */
export function isExportKey(value: string): boolean {
  return exportKeyPattern.test(value);
}
