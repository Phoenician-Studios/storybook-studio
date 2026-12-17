-- SS-107: image moderation state on each asset. Hand-written instead of
-- drizzle-kit's table rebuild: D1 ignores PRAGMA foreign_keys=OFF, so
-- dropping `asset` would cascade (pages, covers, AI versions, characters).
-- ADD COLUMN with a column CHECK gives the same constraint without a rebuild.
-- Every existing asset starts `unchecked` (shown while it waits, as today).
ALTER TABLE `asset` ADD `moderation_status` text DEFAULT 'unchecked' NOT NULL CONSTRAINT "asset_moderation_status_check" CHECK("moderation_status" in ('unchecked', 'held', 'passed', 'blocked'));--> statement-breakpoint
ALTER TABLE `asset` ADD `moderated_at` integer;
--> statement-breakpoint
-- SS-107 (Codex, PR #87): image moderation can change what a book prints
-- without touching a page: a chosen AI version that becomes hidden stops
-- being the page's picture (the original shows instead), and an approved
-- image shows again. Like 0024's triggers, a change between shown
-- (`unchecked`, `passed`) and hidden (`held`, `blocked`) of an image the book
-- shows (a page's drawing, the front cover's picture, or a chosen AI version
-- made from the page's current drawing) bumps `book.content_revision` and
-- sends an approved book back to `review`, so an approval or a PDF made
-- before it no longer counts. A check that passes an `unchecked` image
-- changes nothing the book shows, so it doesn't count.
CREATE TRIGGER `book_content_on_asset_moderation` AFTER UPDATE OF `moderation_status` ON `asset`
WHEN NEW.`book_id` IS NOT NULL
	AND (OLD.`moderation_status` IN ('unchecked', 'passed')) <> (NEW.`moderation_status` IN ('unchecked', 'passed'))
BEGIN
	UPDATE `book` SET `content_revision` = `content_revision` + 1, `status` = CASE WHEN `status` = 'approved' THEN 'review' ELSE `status` END
	WHERE `id` = NEW.`book_id` AND (
		EXISTS (SELECT 1 FROM `page` WHERE `page`.`book_id` = NEW.`book_id` AND `page`.`drawing_asset_id` = NEW.`id`)
		OR EXISTS (SELECT 1 FROM `cover` WHERE `cover`.`book_id` = NEW.`book_id` AND `cover`.`front_image_asset_id` = NEW.`id`)
		OR EXISTS (SELECT 1 FROM `ai_version` v JOIN `page` p ON p.`id` = v.`page_id`
			WHERE v.`asset_id` = NEW.`id` AND p.`book_id` = NEW.`book_id` AND v.`chosen_at` IS NOT NULL AND v.`source_asset_id` = p.`drawing_asset_id`)
	);
END;
