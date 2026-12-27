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
WHERE EXISTS (SELECT 1 FROM `ai_use_log` k WHERE k.`page_id` = `page_version`.`page_id` AND k.`feature` = 'draft_kept' AND k.`occurred_at` <= `page_version`.`saved_at`);
