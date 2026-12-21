import { IMAGE_HEADER_BYTES, imagePixelSize, preflightBook, printSpecs, type PreflightPicture, type PreflightResult } from "@storybook-studio/book-layout";
import { asc, eq } from "drizzle-orm";
import { asset, cover, page } from "../schema";
import type { printProducts } from "../schema";
import { authorize } from "./authorize";
import type { AccessContext } from "./context";
import { InvalidInputError } from "./errors";
import { loadBookResource } from "./loaders";
import type { MediaBucket } from "./media/context";
import { originalArtDrawings, shownPictures } from "./shownPictures";

// Preflight for the print-checks screen (SS-95): the book's pages, the
// picture each one shows (shownPictures, the rule print uses) and the front
// cover picture, run through `preflightBook` from packages/book-layout for a
// print format. Pictures are measured from the first bytes of each file only
// (a ranged R2 read), never decoded or returned. The result holds codes, page
// numbers and resolutions, never the child's words or pictures.
//
// `book.read`: anyone who may read the book may see its print checks (the
// child in the editor, the parent before approving). Approval itself stays
// behind the grown-up PIN (`approveBook`).
//
// With `originalArt`, the checks include the "Original art" spread (SS-131):
// its pages in the count and each of its drawings at its size in the spread.

type Product = (typeof printProducts)[number];

export interface BookPreflightView {
  readonly bookId: string;
  readonly product: Product;
  readonly result: PreflightResult;
  /**
   * The story pages (1-based) whose kept original the "Original art" spread
   * would show (SS-131): the pages that print an AI version. Listed whether or
   * not the checks ran with the spread, so the screen can offer it.
   */
  readonly originalArtPages: readonly number[];
}

async function pixelSize(bucket: MediaBucket, key: string): Promise<PreflightPicture["size"]> {
  const object = await bucket.get(key, { range: { offset: 0, length: IMAGE_HEADER_BYTES } });
  if (object === null) return null;
  const reader = object.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  // Read at most the header, even from a store that ignores the range.
  while (total < IMAGE_HEADER_BYTES) {
    const { done, value } = await reader.read();
    if (done) break;
    const chunk = value instanceof Uint8Array ? value : new Uint8Array(value as ArrayBuffer);
    chunks.push(chunk);
    total += chunk.byteLength;
  }
  await reader.cancel().catch(() => undefined);
  const bytes = new Uint8Array(Math.min(total, IMAGE_HEADER_BYTES));
  let at = 0;
  for (const chunk of chunks) {
    const part = chunk.subarray(0, bytes.length - at);
    bytes.set(part, at);
    at += part.length;
    if (at >= bytes.length) break;
  }
  return imagePixelSize(bytes);
}

export interface BookPreflightOptions {
  /** Check the book as printed with the "Original art" spread (SS-131). */
  readonly originalArt?: boolean;
}

/** Run the print checks on a book for `product` (until a book stores its format, the caller says which). */
export async function getBookPreflight(
  ctx: AccessContext,
  bucket: MediaBucket,
  bookId: string,
  product: Product,
  options: BookPreflightOptions = {},
): Promise<BookPreflightView> {
  const resource = await loadBookResource(ctx.db, bookId);
  await authorize(ctx, "book.read", resource, { type: "book", id: bookId });
  const spec = (printSpecs as Readonly<Record<string, (typeof printSpecs)[Product] | undefined>>)[product];
  if (spec === undefined) throw new InvalidInputError("product");

  const [pages, [coverRow]] = await ctx.db.batch([
    ctx.db
      .select({ id: page.id, layout: page.layout, text: page.text, drawingAssetId: page.drawingAssetId, drawingKey: asset.r2Key, drawingType: asset.contentType })
      .from(page)
      .leftJoin(asset, eq(asset.id, page.drawingAssetId))
      .where(eq(page.bookId, bookId))
      .orderBy(asc(page.position)),
    ctx.db.select({ imageKey: asset.r2Key }).from(cover).leftJoin(asset, eq(asset.id, cover.frontImageAssetId)).where(eq(cover.bookId, bookId)),
  ]);
  const shown = await shownPictures(ctx.db, pages);
  const sizes = await Promise.all(shown.map((picture) => (picture ? pixelSize(bucket, picture.key) : null)));
  const coverKey = coverRow?.imageKey ?? null;
  const candidates = originalArtDrawings(pages, shown);
  const originals = options.originalArt === true ? candidates : [];
  const originalSizes = await Promise.all(originals.map((o) => pixelSize(bucket, o.key)));

  const result = preflightBook(
    {
      pages: pages.map((p, i) => {
        const picture = shown[i] ?? null;
        // An AI version is fitted to the picture box; the child's drawing is a whole page (print's html.ts).
        return { layout: p.layout, text: p.text, picture: picture ? { size: sizes[i] ?? null, placement: picture.ai ? "fit" : "page" } : null };
      }),
      coverPicture: coverKey === null ? null : { size: await pixelSize(bucket, coverKey) },
      originalArt: originals.map((o, i) => ({ page: o.page, size: originalSizes[i] ?? null })),
    },
    spec,
  );
  return { bookId, product, result, originalArtPages: candidates.map((o) => o.page) };
}
