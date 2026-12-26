-- SS-238: AI story drafts for parent-written books. Adds the feature
-- `story_draft` to the lists `ai_use_log` and `moderation_flag` accept. SQLite
-- can't change a CHECK in place, so drizzle-kit rebuilds both tables (create
-- new, copy, drop, rename). Safe on D1, which ignores PRAGMA
-- foreign_keys=OFF: no table has a foreign key to either one, so dropping the
-- old table cascades nothing, and the copy fires no trigger (none is on the
-- new table yet).
--
-- Dropping `ai_use_log` drops its two book-credit triggers (migration 0043),
-- so they are recreated by hand at the end, with `story_draft` in the logged
-- credit features (aiCreditFeatures; a test in approvalGate.authz checks the
-- triggers against `loggedCreditFeatures`).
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
	CONSTRAINT "ai_use_log_feature_check" CHECK("__new_ai_use_log"."feature" in ('story_coach', 'word_helper', 'read_aloud', 'magic_polish', 'parent_writing_help', 'page_ideas', 'page_draft', 'storylines', 'story_draft', 'voice_to_text', 'word_helper_accepted')),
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
CREATE TABLE `__new_moderation_flag` (
	`id` text PRIMARY KEY NOT NULL,
	`family_id` text NOT NULL,
	`book_id` text,
	`page_id` text,
	`asset_id` text,
	`source` text NOT NULL,
	`category` text NOT NULL,
	`ai_feature` text,
	`field` text,
	`status` text DEFAULT 'open' NOT NULL,
	`resolved_by` text,
	`created_at` integer NOT NULL,
	`resolved_at` integer,
	`decision` text,
	`escalated_by` text,
	`escalated_at` integer,
	`decided_at` integer,
	`kept_for_print_by` text,
	`kept_for_print_at` integer,
	`kept_for_print_revision` integer,
	FOREIGN KEY (`family_id`) REFERENCES `family`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`book_id`) REFERENCES `book`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`page_id`) REFERENCES `page`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`asset_id`) REFERENCES `asset`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "moderation_flag_source_check" CHECK("__new_moderation_flag"."source" in ('text_filter', 'image_moderation', 'ai_output', 'user_report', 'staff')),
	CONSTRAINT "moderation_flag_category_check" CHECK("__new_moderation_flag"."category" in ('personal_info', 'profanity', 'unsafe_image', 'fan_art', 'abuse_disclosure', 'other', 'sexual_content', 'violence', 'self_harm', 'hate', 'dangerous_activity', 'grooming')),
	CONSTRAINT "moderation_flag_status_check" CHECK("__new_moderation_flag"."status" in ('open', 'resolved', 'dismissed')),
	CONSTRAINT "moderation_flag_ai_feature_check" CHECK("__new_moderation_flag"."ai_feature" in ('story_coach', 'word_helper', 'read_aloud', 'magic_polish', 'parent_writing_help', 'page_ideas', 'page_draft', 'storylines', 'story_draft')),
	CONSTRAINT "moderation_flag_field_check" CHECK("__new_moderation_flag"."field" in ('page_text', 'book_title', 'cover_title', 'back_blurb', 'dedication', 'suggestion')),
	CONSTRAINT "moderation_flag_decision_check" CHECK("__new_moderation_flag"."decision" in ('approved', 'blocked', 'change_requested', 'escalated'))
);
--> statement-breakpoint
INSERT INTO `__new_moderation_flag`("id", "family_id", "book_id", "page_id", "asset_id", "source", "category", "ai_feature", "field", "status", "resolved_by", "created_at", "resolved_at", "decision", "escalated_by", "escalated_at", "decided_at", "kept_for_print_by", "kept_for_print_at", "kept_for_print_revision") SELECT "id", "family_id", "book_id", "page_id", "asset_id", "source", "category", "ai_feature", "field", "status", "resolved_by", "created_at", "resolved_at", "decision", "escalated_by", "escalated_at", "decided_at", "kept_for_print_by", "kept_for_print_at", "kept_for_print_revision" FROM `moderation_flag`;--> statement-breakpoint
DROP TABLE `moderation_flag`;--> statement-breakpoint
ALTER TABLE `__new_moderation_flag` RENAME TO `moderation_flag`;--> statement-breakpoint
CREATE INDEX `moderation_flag_status_idx` ON `moderation_flag` (`status`,`created_at`);--> statement-breakpoint
CREATE INDEX `moderation_flag_family_idx` ON `moderation_flag` (`family_id`);--> statement-breakpoint
-- Hand-written (drizzle-kit doesn't model triggers): the book credit triggers
-- of migration 0043, recreated on the rebuilt table, now also counting
-- story_draft.
CREATE TRIGGER `book_content_on_ai_credit_insert` AFTER INSERT ON `ai_use_log`
WHEN NEW.`feature` IN ('story_coach', 'word_helper', 'parent_writing_help', 'page_ideas', 'page_draft', 'storylines', 'story_draft')
	AND EXISTS (SELECT 1 FROM `page` WHERE `id` = NEW.`page_id` AND `book_id` = NEW.`book_id`)
	AND NOT EXISTS (
		SELECT 1 FROM `ai_use_log` WHERE `book_id` = NEW.`book_id` AND `id` <> NEW.`id` AND `feature` IN ('story_coach', 'word_helper', 'parent_writing_help', 'page_ideas', 'page_draft', 'storylines', 'story_draft')
			AND `page_id` IN (SELECT `id` FROM `page` WHERE `book_id` = NEW.`book_id`)
	)
BEGIN
	UPDATE `book` SET `content_revision` = `content_revision` + 1, `status` = CASE WHEN `status` = 'approved' THEN 'review' ELSE `status` END WHERE `id` = NEW.`book_id`;
END;
--> statement-breakpoint
CREATE TRIGGER `book_content_on_ai_credit_delete` AFTER DELETE ON `ai_use_log`
WHEN OLD.`feature` IN ('story_coach', 'word_helper', 'parent_writing_help', 'page_ideas', 'page_draft', 'storylines', 'story_draft')
	AND EXISTS (SELECT 1 FROM `page` WHERE `id` = OLD.`page_id` AND `book_id` = OLD.`book_id`)
	AND NOT EXISTS (
		SELECT 1 FROM `ai_use_log` WHERE `book_id` = OLD.`book_id` AND `feature` IN ('story_coach', 'word_helper', 'parent_writing_help', 'page_ideas', 'page_draft', 'storylines', 'story_draft')
			AND `page_id` IN (SELECT `id` FROM `page` WHERE `book_id` = OLD.`book_id`)
	)
BEGIN
	UPDATE `book` SET `content_revision` = `content_revision` + 1, `status` = CASE WHEN `status` = 'approved' THEN 'review' ELSE `status` END WHERE `id` = OLD.`book_id`;
END;
