-- SS-72: voice typing. Adds the `voice_input` consent purpose (its own
-- toggle, user decision 2026-12-19, option 1A) to `consent_record`, and
-- `voice_to_text` to the features `ai_use_log` accepts (the per-book log of
-- speech-model use; never counted towards the AI credit), and creates
-- `voice_quota_window`, voice typing's own per-minute rate limit (apart from
-- the AI helpers' `ai_quota_window`). SQLite can't change
-- a CHECK in place, so drizzle-kit rebuilds both tables (create new, copy,
-- drop, rename). Safe on D1, which ignores PRAGMA foreign_keys=OFF: no table
-- has a foreign key to either one, so dropping the old table cascades
-- nothing, and the copy fires no trigger (none is on the new tables yet).
-- `moderation_flag` keeps its list: it names AI helpers only.
--
-- Dropping `ai_use_log` drops its two book-credit triggers (migrations 0024
-- and 0029), so they are recreated by hand at the end, unchanged: voice
-- typing writes the child's own words and isn't a credit feature
-- (aiCreditFeatures; a test in approvalGate.authz checks the triggers).
CREATE TABLE `voice_quota_window` (
	`id` text PRIMARY KEY NOT NULL,
	`family_id` text NOT NULL,
	`child_profile_id` text,
	`scope` text NOT NULL,
	`subject_id` text NOT NULL,
	`window_start` integer NOT NULL,
	`units` integer NOT NULL,
	FOREIGN KEY (`family_id`) REFERENCES `family`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`child_profile_id`) REFERENCES `child_profile`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "voice_quota_window_scope_check" CHECK("voice_quota_window"."scope" in ('family', 'child')),
	CONSTRAINT "voice_quota_window_units_check" CHECK("voice_quota_window"."units" >= 0),
	CONSTRAINT "voice_quota_window_subject_check" CHECK(("voice_quota_window"."scope" = 'family' AND "voice_quota_window"."subject_id" = "voice_quota_window"."family_id" AND "voice_quota_window"."child_profile_id" IS NULL) OR ("voice_quota_window"."scope" = 'child' AND "voice_quota_window"."subject_id" = "voice_quota_window"."child_profile_id"))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `voice_quota_window_subject_idx` ON `voice_quota_window` (`scope`,`subject_id`,`window_start`);--> statement-breakpoint
CREATE INDEX `voice_quota_window_start_idx` ON `voice_quota_window` (`window_start`);--> statement-breakpoint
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
	CONSTRAINT "ai_use_log_feature_check" CHECK("__new_ai_use_log"."feature" in ('story_coach', 'word_helper', 'read_aloud', 'magic_polish', 'parent_writing_help', 'voice_to_text')),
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
CREATE INDEX `ai_use_log_child_idx` ON `ai_use_log` (`child_profile_id`);--> statement-breakpoint
CREATE TABLE `__new_consent_record` (
	`id` text PRIMARY KEY NOT NULL,
	`family_id` text NOT NULL,
	`parent_user_id` text,
	`child_profile_id` text,
	`purpose` text NOT NULL,
	`action` text NOT NULL,
	`method` text,
	`notice_version` text NOT NULL,
	`recorded_at` integer NOT NULL,
	FOREIGN KEY (`family_id`) REFERENCES `family`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`parent_user_id`) REFERENCES `parent_user`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`child_profile_id`) REFERENCES `child_profile`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "consent_record_purpose_check" CHECK("__new_consent_record"."purpose" in ('vpc', 'ai_features', 'narration', 'voice_input', 'gallery', 'co_authors', 'share_links', 'analytics')),
	CONSTRAINT "consent_record_action_check" CHECK("__new_consent_record"."action" in ('granted', 'revoked')),
	CONSTRAINT "consent_record_method_check" CHECK("__new_consent_record"."method" in ('card_check', 'id_check', 'knowledge_based', 'text_plus', 'consent_vendor', 'local_test')),
	CONSTRAINT "consent_record_vpc_method_check" CHECK("__new_consent_record"."purpose" <> 'vpc' OR "__new_consent_record"."action" <> 'granted' OR "__new_consent_record"."method" IS NOT NULL)
);
--> statement-breakpoint
INSERT INTO `__new_consent_record`("id", "family_id", "parent_user_id", "child_profile_id", "purpose", "action", "method", "notice_version", "recorded_at") SELECT "id", "family_id", "parent_user_id", "child_profile_id", "purpose", "action", "method", "notice_version", "recorded_at" FROM `consent_record`;--> statement-breakpoint
DROP TABLE `consent_record`;--> statement-breakpoint
ALTER TABLE `__new_consent_record` RENAME TO `consent_record`;--> statement-breakpoint
CREATE INDEX `consent_record_lookup_idx` ON `consent_record` (`family_id`,`child_profile_id`,`purpose`,`recorded_at`);
--> statement-breakpoint
-- Hand-written (drizzle-kit doesn't model triggers): migration 0029's book
-- credit triggers, recreated on the rebuilt table, unchanged.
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
