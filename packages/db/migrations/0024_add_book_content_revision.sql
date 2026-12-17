ALTER TABLE `book` ADD `content_revision` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
-- SS-96: hand-written (drizzle-kit doesn't model triggers). Any change to
-- what a book prints (its title, pages, cover, theme or chosen pictures)
-- bumps `book.content_revision` and sends an approved book back to `review`,
-- inside the changing statement's own transaction, whichever code path makes
-- it. `approveBook` approves only the revision it checked. A write that
-- changes nothing (the same value saved again) doesn't count.
CREATE TRIGGER `book_content_on_title_update` AFTER UPDATE OF `title` ON `book`
WHEN NEW.`title` IS NOT OLD.`title`
BEGIN
	UPDATE `book` SET `content_revision` = `content_revision` + 1, `status` = CASE WHEN `status` = 'approved' THEN 'review' ELSE `status` END WHERE `id` = NEW.`id`;
END;
--> statement-breakpoint
CREATE TRIGGER `book_content_on_page_insert` AFTER INSERT ON `page`
BEGIN
	UPDATE `book` SET `content_revision` = `content_revision` + 1, `status` = CASE WHEN `status` = 'approved' THEN 'review' ELSE `status` END WHERE `id` = NEW.`book_id`;
END;
--> statement-breakpoint
CREATE TRIGGER `book_content_on_page_update` AFTER UPDATE OF `book_id`, `position`, `layout`, `text`, `drawing_asset_id`, `writer_contributor_id`, `illustrator_contributor_id` ON `page`
WHEN NEW.`book_id` IS NOT OLD.`book_id` OR NEW.`position` IS NOT OLD.`position` OR NEW.`layout` IS NOT OLD.`layout` OR NEW.`text` IS NOT OLD.`text`
	OR NEW.`drawing_asset_id` IS NOT OLD.`drawing_asset_id` OR NEW.`writer_contributor_id` IS NOT OLD.`writer_contributor_id`
	OR NEW.`illustrator_contributor_id` IS NOT OLD.`illustrator_contributor_id`
BEGIN
	UPDATE `book` SET `content_revision` = `content_revision` + 1, `status` = CASE WHEN `status` = 'approved' THEN 'review' ELSE `status` END WHERE `id` IN (NEW.`book_id`, OLD.`book_id`);
END;
--> statement-breakpoint
CREATE TRIGGER `book_content_on_page_delete` AFTER DELETE ON `page`
BEGIN
	UPDATE `book` SET `content_revision` = `content_revision` + 1, `status` = CASE WHEN `status` = 'approved' THEN 'review' ELSE `status` END WHERE `id` = OLD.`book_id`;
END;
--> statement-breakpoint
CREATE TRIGGER `book_content_on_cover_insert` AFTER INSERT ON `cover`
BEGIN
	UPDATE `book` SET `content_revision` = `content_revision` + 1, `status` = CASE WHEN `status` = 'approved' THEN 'review' ELSE `status` END WHERE `id` = NEW.`book_id`;
END;
--> statement-breakpoint
CREATE TRIGGER `book_content_on_cover_update` AFTER UPDATE OF `book_id`, `title`, `back_blurb`, `dedication`, `front_image_asset_id`, `author_image_asset_id` ON `cover`
WHEN NEW.`book_id` IS NOT OLD.`book_id` OR NEW.`title` IS NOT OLD.`title` OR NEW.`back_blurb` IS NOT OLD.`back_blurb`
	OR NEW.`dedication` IS NOT OLD.`dedication` OR NEW.`front_image_asset_id` IS NOT OLD.`front_image_asset_id`
	OR NEW.`author_image_asset_id` IS NOT OLD.`author_image_asset_id`
BEGIN
	UPDATE `book` SET `content_revision` = `content_revision` + 1, `status` = CASE WHEN `status` = 'approved' THEN 'review' ELSE `status` END WHERE `id` IN (NEW.`book_id`, OLD.`book_id`);
END;
--> statement-breakpoint
CREATE TRIGGER `book_content_on_cover_delete` AFTER DELETE ON `cover`
BEGIN
	UPDATE `book` SET `content_revision` = `content_revision` + 1, `status` = CASE WHEN `status` = 'approved' THEN 'review' ELSE `status` END WHERE `id` = OLD.`book_id`;
END;
--> statement-breakpoint
CREATE TRIGGER `book_content_on_theme_insert` AFTER INSERT ON `theme`
BEGIN
	UPDATE `book` SET `content_revision` = `content_revision` + 1, `status` = CASE WHEN `status` = 'approved' THEN 'review' ELSE `status` END WHERE `id` = NEW.`book_id`;
END;
--> statement-breakpoint
CREATE TRIGGER `book_content_on_theme_update` AFTER UPDATE OF `book_id`, `font_key`, `palette_key`, `border_key` ON `theme`
WHEN NEW.`book_id` IS NOT OLD.`book_id` OR NEW.`font_key` IS NOT OLD.`font_key` OR NEW.`palette_key` IS NOT OLD.`palette_key`
	OR NEW.`border_key` IS NOT OLD.`border_key`
BEGIN
	UPDATE `book` SET `content_revision` = `content_revision` + 1, `status` = CASE WHEN `status` = 'approved' THEN 'review' ELSE `status` END WHERE `id` IN (NEW.`book_id`, OLD.`book_id`);
END;
--> statement-breakpoint
CREATE TRIGGER `book_content_on_theme_delete` AFTER DELETE ON `theme`
BEGIN
	UPDATE `book` SET `content_revision` = `content_revision` + 1, `status` = CASE WHEN `status` = 'approved' THEN 'review' ELSE `status` END WHERE `id` = OLD.`book_id`;
END;
--> statement-breakpoint
-- A chosen AI version is the picture a page prints (shownPictures).
CREATE TRIGGER `book_content_on_ai_version_insert` AFTER INSERT ON `ai_version`
WHEN NEW.`chosen_at` IS NOT NULL
BEGIN
	UPDATE `book` SET `content_revision` = `content_revision` + 1, `status` = CASE WHEN `status` = 'approved' THEN 'review' ELSE `status` END WHERE `id` = NEW.`book_id`;
END;
--> statement-breakpoint
CREATE TRIGGER `book_content_on_ai_version_update` AFTER UPDATE OF `book_id`, `page_id`, `asset_id`, `chosen_at` ON `ai_version`
WHEN (NEW.`chosen_at` IS NOT NULL OR OLD.`chosen_at` IS NOT NULL)
	AND (NEW.`book_id` IS NOT OLD.`book_id` OR NEW.`page_id` IS NOT OLD.`page_id` OR NEW.`asset_id` IS NOT OLD.`asset_id` OR NEW.`chosen_at` IS NOT OLD.`chosen_at`)
BEGIN
	UPDATE `book` SET `content_revision` = `content_revision` + 1, `status` = CASE WHEN `status` = 'approved' THEN 'review' ELSE `status` END WHERE `id` IN (NEW.`book_id`, OLD.`book_id`);
END;
--> statement-breakpoint
CREATE TRIGGER `book_content_on_ai_version_delete` AFTER DELETE ON `ai_version`
WHEN OLD.`chosen_at` IS NOT NULL
BEGIN
	UPDATE `book` SET `content_revision` = `content_revision` + 1, `status` = CASE WHEN `status` = 'approved' THEN 'review' ELSE `status` END WHERE `id` = OLD.`book_id`;
END;
--> statement-breakpoint
-- The printed credits (creditedAuthors, SS-92) are the people credited on a
-- page, children by nickname and age band. A page's credit columns are in the
-- page trigger above (a deleted contributor sets them to null, which fires it
-- too). These cover the rest: a credited contributor row pointing at someone
-- else, and a credited child's nickname or age band. People on the book with
-- no page don't print, so adding or removing them doesn't count.
CREATE TRIGGER `book_content_on_credited_contributor_update` AFTER UPDATE OF `book_id`, `parent_user_id`, `child_profile_id` ON `contributor`
WHEN (NEW.`book_id` IS NOT OLD.`book_id` OR NEW.`parent_user_id` IS NOT OLD.`parent_user_id` OR NEW.`child_profile_id` IS NOT OLD.`child_profile_id`)
	AND EXISTS (SELECT 1 FROM `page` WHERE `writer_contributor_id` = NEW.`id` OR `illustrator_contributor_id` = NEW.`id`)
BEGIN
	UPDATE `book` SET `content_revision` = `content_revision` + 1, `status` = CASE WHEN `status` = 'approved' THEN 'review' ELSE `status` END
	WHERE `id` IN (SELECT `book_id` FROM `page` WHERE `writer_contributor_id` = NEW.`id` OR `illustrator_contributor_id` = NEW.`id`);
END;
--> statement-breakpoint
CREATE TRIGGER `book_content_on_credited_child_update` AFTER UPDATE OF `nickname`, `age_band` ON `child_profile`
WHEN NEW.`nickname` IS NOT OLD.`nickname` OR NEW.`age_band` IS NOT OLD.`age_band`
BEGIN
	UPDATE `book` SET `content_revision` = `content_revision` + 1, `status` = CASE WHEN `status` = 'approved' THEN 'review' ELSE `status` END
	WHERE `id` IN (
		SELECT `page`.`book_id` FROM `page` JOIN `contributor`
			ON `contributor`.`id` = `page`.`writer_contributor_id` OR `contributor`.`id` = `page`.`illustrator_contributor_id`
		WHERE `contributor`.`child_profile_id` = NEW.`id`
	);
END;
--> statement-breakpoint
-- The book credit ("polished with AI helpers", printed on the copyright page)
-- turns on with the first Story Coach or Word Helper use logged on one of the
-- book's pages, and off when the last one goes (printRender, getBookAiState:
-- `loggedCreditFeatures`; a test checks this list against it). Only that
-- change counts: more uses while the credit is already on don't. AI-use rows
-- are never updated.
CREATE TRIGGER `book_content_on_ai_credit_insert` AFTER INSERT ON `ai_use_log`
WHEN NEW.`feature` IN ('story_coach', 'word_helper')
	AND EXISTS (SELECT 1 FROM `page` WHERE `id` = NEW.`page_id` AND `book_id` = NEW.`book_id`)
	AND NOT EXISTS (
		SELECT 1 FROM `ai_use_log` WHERE `book_id` = NEW.`book_id` AND `id` <> NEW.`id` AND `feature` IN ('story_coach', 'word_helper')
			AND `page_id` IN (SELECT `id` FROM `page` WHERE `book_id` = NEW.`book_id`)
	)
BEGIN
	UPDATE `book` SET `content_revision` = `content_revision` + 1, `status` = CASE WHEN `status` = 'approved' THEN 'review' ELSE `status` END WHERE `id` = NEW.`book_id`;
END;
--> statement-breakpoint
CREATE TRIGGER `book_content_on_ai_credit_delete` AFTER DELETE ON `ai_use_log`
WHEN OLD.`feature` IN ('story_coach', 'word_helper')
	AND EXISTS (SELECT 1 FROM `page` WHERE `id` = OLD.`page_id` AND `book_id` = OLD.`book_id`)
	AND NOT EXISTS (
		SELECT 1 FROM `ai_use_log` WHERE `book_id` = OLD.`book_id` AND `feature` IN ('story_coach', 'word_helper')
			AND `page_id` IN (SELECT `id` FROM `page` WHERE `book_id` = OLD.`book_id`)
	)
BEGIN
	UPDATE `book` SET `content_revision` = `content_revision` + 1, `status` = CASE WHEN `status` = 'approved' THEN 'review' ELSE `status` END WHERE `id` = OLD.`book_id`;
END;
