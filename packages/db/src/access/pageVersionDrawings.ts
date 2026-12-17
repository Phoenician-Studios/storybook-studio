import { sql, type SQL } from "drizzle-orm";

// Earlier drawings that page versions (SS-76) hold, and that a deletion of
// some versions would leave unused. Internal to the data-access modules:
// callers authorize first and put the result in the same batch, before the
// statements that delete the versions.

/**
 * SQL on `asset`: a drawing held by a version that is going (`going`, on a
 * `page_version` alias) and by nothing that stays: no version that stays, no
 * page that stays (`pageGoing`, on a `page` alias, marks pages going in the
 * same batch), no cover and no AI version. A NULL credit makes `going`
 * NULL, which counts as staying (COALESCE), so a drawing is never taken from
 * a version that stays.
 */
export function drawingsLeftByVersions(going: (alias: SQL) => SQL, pageGoing: (alias: SQL) => SQL = () => sql`0`): SQL {
  const v = sql.raw("v");
  const k = sql.raw("k");
  const p = sql.raw("p");
  return sql`(asset.id IN (SELECT v.drawing_asset_id FROM page_version v WHERE v.drawing_asset_id IS NOT NULL AND ${going(v)})
    AND NOT EXISTS (SELECT 1 FROM page_version k WHERE k.drawing_asset_id = asset.id AND NOT COALESCE(${going(k)}, 0))
    AND NOT EXISTS (SELECT 1 FROM page p WHERE (p.drawing_asset_id = asset.id OR p.narration_asset_id = asset.id) AND NOT COALESCE(${pageGoing(p)}, 0))
    AND NOT EXISTS (SELECT 1 FROM cover c WHERE c.front_image_asset_id = asset.id OR c.author_image_asset_id = asset.id)
    AND NOT EXISTS (SELECT 1 FROM ai_version a WHERE a.asset_id = asset.id))`;
}
