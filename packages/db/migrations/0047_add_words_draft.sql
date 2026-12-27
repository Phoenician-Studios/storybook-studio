ALTER TABLE `page` ADD `words_draft` text;--> statement-breakpoint
ALTER TABLE `page_version` ADD `words_draft` text;--> statement-breakpoint
-- Hand-written backfill (SS-248): pages that already hold drafted words keep their label and credit.
-- A page draft is always asked for on its page in the day before it is kept; else it was a story draft.
UPDATE `page` SET `words_draft` = CASE WHEN EXISTS (
	SELECT 1 FROM `ai_use_log` k JOIN `ai_use_log` a ON a.`page_id` = k.`page_id`
	WHERE k.`page_id` = `page`.`id` AND k.`feature` = 'draft_kept' AND a.`feature` = 'page_draft'
		AND a.`occurred_at` BETWEEN k.`occurred_at` - 86400000 AND k.`occurred_at`
) THEN 'page' ELSE 'story' END
WHERE `id` IN (SELECT `page_id` FROM `ai_use_log` WHERE `feature` = 'draft_kept');--> statement-breakpoint
UPDATE `page_version` SET `words_draft` = (SELECT p.`words_draft` FROM `page` p WHERE p.`id` = `page_version`.`page_id`)
WHERE EXISTS (SELECT 1 FROM `ai_use_log` k WHERE k.`page_id` = `page_version`.`page_id` AND k.`feature` = 'draft_kept' AND k.`occurred_at` <= `page_version`.`saved_at`);--> statement-breakpoint
-- The page trigger from 0024, now also for a page gaining or losing its AI label: that alone can change
-- the printed credit, when a version with the same words is put back. After the backfill, which changes no credit.
DROP TRIGGER `book_content_on_page_update`;--> statement-breakpoint
CREATE TRIGGER `book_content_on_page_update` AFTER UPDATE OF `book_id`, `position`, `layout`, `text`, `drawing_asset_id`, `writer_contributor_id`, `illustrator_contributor_id`, `words_draft` ON `page`
WHEN NEW.`book_id` IS NOT OLD.`book_id` OR NEW.`position` IS NOT OLD.`position` OR NEW.`layout` IS NOT OLD.`layout` OR NEW.`text` IS NOT OLD.`text`
	OR NEW.`drawing_asset_id` IS NOT OLD.`drawing_asset_id` OR NEW.`writer_contributor_id` IS NOT OLD.`writer_contributor_id`
	OR NEW.`illustrator_contributor_id` IS NOT OLD.`illustrator_contributor_id`
	OR (NEW.`words_draft` IS NULL) <> (OLD.`words_draft` IS NULL)
BEGIN
	UPDATE `book` SET `content_revision` = `content_revision` + 1, `status` = CASE WHEN `status` = 'approved' THEN 'review' ELSE `status` END WHERE `id` IN (NEW.`book_id`, OLD.`book_id`);
END;
