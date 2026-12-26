import { sql, type SQL } from "drizzle-orm";
import type { aiVersionFeatures } from "../schema";

// The one rule for when a chosen AI version is what its page shows (SS-86,
// SS-237): it goes with the drawing the page has now. A Magic Polish version
// was made from that drawing. A page picture was made from the page's words,
// so it can stand on a page with no drawing; its `source_asset_id` is the
// drawing the page had when it was asked for, or null. Either way a new
// drawing by the author takes the page back.
//
// Migration 0043's triggers on `asset` repeat this rule.

/** SQL: version `v` goes with the current drawing of page `p`. Pass the two table names or aliases. */
export function versionIsCurrent(v: string, p: string): SQL {
  return sql.raw(`(${v}.source_asset_id IS ${p}.drawing_asset_id AND (${v}.source_asset_id IS NOT NULL OR ${v}.feature = 'page_picture'))`);
}

export interface VersionSource {
  readonly sourceAssetId: string | null;
  readonly feature: (typeof aiVersionFeatures)[number];
}

/** The same rule for rows already read. */
export function isCurrentVersion(version: VersionSource, drawingAssetId: string | null): boolean {
  return version.sourceAssetId === drawingAssetId && (version.sourceAssetId !== null || version.feature === "page_picture");
}
