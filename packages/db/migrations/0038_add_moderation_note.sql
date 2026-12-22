-- SS-205: what image moderation noted for the parent on a picture it let
-- through. Hand-written instead of drizzle-kit's table rebuild: D1 ignores
-- PRAGMA foreign_keys=OFF, so dropping `asset` would cascade (as in 0030).
ALTER TABLE `asset` ADD `moderation_note` text CONSTRAINT "asset_moderation_note_check" CHECK("moderation_note" in ('fantasy_violence'));
--> statement-breakpoint
-- The parent approves a book knowing about its noted pictures. A picture that
-- is noted after the approval (a drawing checked only once moderation was
-- switched on) was never shown to them, so an approved book goes back to
-- `review`, and the content revision moves on, so an approval that was
-- checking the book at that moment misses. Only for a picture that stays
-- shown: one going from hidden to shown is `book_content_on_asset_moderation`'s.
CREATE TRIGGER `book_content_on_asset_moderation_note` AFTER UPDATE OF `moderation_note` ON `asset`
WHEN NEW.`book_id` IS NOT NULL
	AND NEW.`moderation_note` IS NOT NULL AND OLD.`moderation_note` IS NOT NEW.`moderation_note`
	AND OLD.`moderation_status` IN ('unchecked', 'passed') AND NEW.`moderation_status` IN ('unchecked', 'passed')
BEGIN
	UPDATE `book` SET `content_revision` = `content_revision` + 1, `status` = CASE WHEN `status` = 'approved' THEN 'review' ELSE `status` END
	WHERE `id` = NEW.`book_id` AND (
		EXISTS (SELECT 1 FROM `page` WHERE `page`.`book_id` = NEW.`book_id` AND `page`.`drawing_asset_id` = NEW.`id`)
		OR EXISTS (SELECT 1 FROM `cover` WHERE `cover`.`book_id` = NEW.`book_id` AND `cover`.`front_image_asset_id` = NEW.`id`)
		OR EXISTS (SELECT 1 FROM `ai_version` v JOIN `page` p ON p.`id` = v.`page_id`
			WHERE v.`asset_id` = NEW.`id` AND p.`book_id` = NEW.`book_id` AND v.`chosen_at` IS NOT NULL AND v.`source_asset_id` = p.`drawing_asset_id`)
	);
END;
