-- SS-78: the word helper. Adds `word_helper_accepted` to the features
-- `ai_use_log` accepts: one row each time a child taps "Use" on a word helper
-- suggestion (feature, page, provider, model, time, who; never the words).
-- SQLite can't change a CHECK in place, so drizzle-kit rebuilds the table
-- (create new, copy, drop, rename). Safe on D1, which ignores PRAGMA
-- foreign_keys=OFF: no table has a foreign key to `ai_use_log`, so dropping
-- the old table cascades nothing, and the copy fires no trigger (none is on
-- the new table yet).
--
-- Dropping `ai_use_log` drops its two book-credit triggers, so they are
-- recreated by hand at the end, unchanged: an accepted suggestion isn't a
-- credit feature itself (the `word_helper` call that made it already is;
-- aiCreditFeatures; a test in approvalGate.authz checks the triggers).
PRAGMA foreign_keys=OFF;--> statement-breakpoint
CREATE TABLE `__new_ai_use_log` (
	`id` text PRIMARY KEY NOT NULL,
	`family_id` text NOT NULL,
	`book_id` text NOT NULL,
	`page_id` text NOT NULL,
	`actor_type` text NOT NULL,
	`child_profile_id` text,
	`feature` text NOT NULL,
	`provider` text NOT NULL,
	`model` text NOT NULL,
	`occurred_at` integer NOT NULL,
	FOREIGN KEY (`family_id`) REFERENCES `family`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`book_id`) REFERENCES `book`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`page_id`) REFERENCES `page`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`child_profile_id`) REFERENCES `child_profile`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "ai_use_log_feature_check" CHECK("__new_ai_use_log"."feature" in ('story_coach', 'word_helper', 'read_aloud', 'magic_polish', 'parent_writing_help', 'voice_to_text', 'word_helper_accepted')),
	CONSTRAINT "ai_use_log_actor_type_check" CHECK("__new_ai_use_log"."actor_type" in ('parent', 'child')),
	CONSTRAINT "ai_use_log_actor_check" CHECK(("__new_ai_use_log"."actor_type" = 'child' AND "__new_ai_use_log"."child_profile_id" IS NOT NULL) OR ("__new_ai_use_log"."actor_type" = 'parent' AND "__new_ai_use_log"."child_profile_id" IS NULL))
);
--> statement-breakpoint
INSERT INTO `__new_ai_use_log`("id", "family_id", "book_id", "page_id", "actor_type", "child_profile_id", "feature", "provider", "model", "occurred_at") SELECT "id", "family_id", "book_id", "page_id", "actor_type", "child_profile_id", "feature", "provider", "model", "occurred_at" FROM `ai_use_log`;--> statement-breakpoint
DROP TABLE `ai_use_log`;--> statement-breakpoint
ALTER TABLE `__new_ai_use_log` RENAME TO `ai_use_log`;--> statement-breakpoint
PRAGMA foreign_keys=ON;--> statement-breakpoint
CREATE INDEX `ai_use_log_book_idx` ON `ai_use_log` (`book_id`,`occurred_at`);--> statement-breakpoint
CREATE INDEX `ai_use_log_page_idx` ON `ai_use_log` (`page_id`);--> statement-breakpoint
CREATE INDEX `ai_use_log_child_idx` ON `ai_use_log` (`child_profile_id`);
--> statement-breakpoint
-- Hand-written (drizzle-kit doesn't model triggers): the book credit
-- triggers of migrations 0029 and 0033, recreated on the rebuilt table,
-- unchanged.
CREATE TRIGGER `book_content_on_ai_credit_insert` AFTER INSERT ON `ai_use_log`
WHEN NEW.`feature` IN ('story_coach', 'word_helper', 'parent_writing_help')
	AND EXISTS (SELECT 1 FROM `page` WHERE `id` = NEW.`page_id` AND `book_id` = NEW.`book_id`)
	AND NOT EXISTS (
		SELECT 1 FROM `ai_use_log` WHERE `book_id` = NEW.`book_id` AND `id` <> NEW.`id` AND `feature` IN ('story_coach', 'word_helper', 'parent_writing_help')
			AND `page_id` IN (SELECT `id` FROM `page` WHERE `book_id` = NEW.`book_id`)
	)
BEGIN
	UPDATE `book` SET `content_revision` = `content_revision` + 1, `status` = CASE WHEN `status` = 'approved' THEN 'review' ELSE `status` END WHERE `id` = NEW.`book_id`;
END;
--> statement-breakpoint
CREATE TRIGGER `book_content_on_ai_credit_delete` AFTER DELETE ON `ai_use_log`
WHEN OLD.`feature` IN ('story_coach', 'word_helper', 'parent_writing_help')
	AND EXISTS (SELECT 1 FROM `page` WHERE `id` = OLD.`page_id` AND `book_id` = OLD.`book_id`)
	AND NOT EXISTS (
		SELECT 1 FROM `ai_use_log` WHERE `book_id` = OLD.`book_id` AND `feature` IN ('story_coach', 'word_helper', 'parent_writing_help')
			AND `page_id` IN (SELECT `id` FROM `page` WHERE `book_id` = OLD.`book_id`)
	)
BEGIN
	UPDATE `book` SET `content_revision` = `content_revision` + 1, `status` = CASE WHEN `status` = 'approved' THEN 'review' ELSE `status` END WHERE `id` = OLD.`book_id`;
END;
