-- SS-237: AI page pictures. Adds the feature `page_picture` to the lists
-- `ai_use_log`, `moderation_flag` and `ai_version` accept, and lets a
-- `magic_polish_request` be for one: a `feature` column, no source drawing
-- needed for a page picture, and one open request per page and feature.
-- SQLite can't change a CHECK in place, so drizzle-kit rebuilds the four
-- tables (create new, copy, drop, rename). Safe on D1, which ignores PRAGMA
-- foreign_keys=OFF: no table has a foreign key to any of them, so dropping an
-- old table cascades nothing, and the copies fire no trigger.
--
-- Hand-written around the rebuilds (drizzle-kit doesn't model triggers):
-- - the two `asset` triggers that read `ai_version` are dropped first, since
--   SQLite refuses to rename a table while a trigger names one that is gone,
--   and recreated at the end;
-- - the triggers that go with the dropped tables are recreated at the end;
-- - every existing `magic_polish_request` is copied as Magic Polish.
DROP TRIGGER `book_content_on_asset_moderation`;--> statement-breakpoint
DROP TRIGGER `book_content_on_asset_moderation_note`;--> statement-breakpoint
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
	CONSTRAINT "ai_use_log_feature_check" CHECK("__new_ai_use_log"."feature" in ('story_coach', 'word_helper', 'read_aloud', 'magic_polish', 'parent_writing_help', 'page_ideas', 'page_draft', 'storylines', 'story_draft', 'page_picture', 'voice_to_text', 'word_helper_accepted')),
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
CREATE TABLE `__new_ai_version` (
	`id` text PRIMARY KEY NOT NULL,
	`family_id` text NOT NULL,
	`book_id` text NOT NULL,
	`page_id` text,
	`slot` text NOT NULL,
	`asset_id` text NOT NULL,
	`source_asset_id` text,
	`feature` text NOT NULL,
	`provider` text NOT NULL,
	`model` text NOT NULL,
	`generated_at` integer NOT NULL,
	`chosen_at` integer,
	`idle_since` integer NOT NULL,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`family_id`) REFERENCES `family`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`book_id`) REFERENCES `book`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`page_id`) REFERENCES `page`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`asset_id`) REFERENCES `asset`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`source_asset_id`) REFERENCES `asset`(`id`) ON UPDATE no action ON DELETE set null,
	CONSTRAINT "ai_version_slot_check" CHECK("__new_ai_version"."slot" in ('drawing')),
	CONSTRAINT "ai_version_feature_check" CHECK("__new_ai_version"."feature" in ('magic_polish', 'page_picture')),
	CONSTRAINT "ai_version_not_its_own_source_check" CHECK("__new_ai_version"."asset_id" <> "__new_ai_version"."source_asset_id")
);
--> statement-breakpoint
INSERT INTO `__new_ai_version`("id", "family_id", "book_id", "page_id", "slot", "asset_id", "source_asset_id", "feature", "provider", "model", "generated_at", "chosen_at", "idle_since", "created_at") SELECT "id", "family_id", "book_id", "page_id", "slot", "asset_id", "source_asset_id", "feature", "provider", "model", "generated_at", "chosen_at", "idle_since", "created_at" FROM `ai_version`;--> statement-breakpoint
DROP TABLE `ai_version`;--> statement-breakpoint
ALTER TABLE `__new_ai_version` RENAME TO `ai_version`;--> statement-breakpoint
CREATE UNIQUE INDEX `ai_version_asset_id_unique` ON `ai_version` (`asset_id`);--> statement-breakpoint
CREATE INDEX `ai_version_page_idx` ON `ai_version` (`page_id`,`slot`);--> statement-breakpoint
CREATE INDEX `ai_version_book_idx` ON `ai_version` (`book_id`);--> statement-breakpoint
CREATE INDEX `ai_version_idle_idx` ON `ai_version` (`idle_since`);--> statement-breakpoint
CREATE INDEX `ai_version_source_idx` ON `ai_version` (`source_asset_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `ai_version_one_chosen_unique` ON `ai_version` (`page_id`,`slot`) WHERE "ai_version"."chosen_at" is not null;--> statement-breakpoint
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
	CONSTRAINT "moderation_flag_ai_feature_check" CHECK("__new_moderation_flag"."ai_feature" in ('story_coach', 'word_helper', 'read_aloud', 'magic_polish', 'parent_writing_help', 'page_ideas', 'page_draft', 'storylines', 'story_draft', 'page_picture')),
	CONSTRAINT "moderation_flag_field_check" CHECK("__new_moderation_flag"."field" in ('page_text', 'book_title', 'cover_title', 'back_blurb', 'dedication', 'suggestion')),
	CONSTRAINT "moderation_flag_decision_check" CHECK("__new_moderation_flag"."decision" in ('approved', 'blocked', 'change_requested', 'escalated'))
);
--> statement-breakpoint
INSERT INTO `__new_moderation_flag`("id", "family_id", "book_id", "page_id", "asset_id", "source", "category", "ai_feature", "field", "status", "resolved_by", "created_at", "resolved_at", "decision", "escalated_by", "escalated_at", "decided_at", "kept_for_print_by", "kept_for_print_at", "kept_for_print_revision") SELECT "id", "family_id", "book_id", "page_id", "asset_id", "source", "category", "ai_feature", "field", "status", "resolved_by", "created_at", "resolved_at", "decision", "escalated_by", "escalated_at", "decided_at", "kept_for_print_by", "kept_for_print_at", "kept_for_print_revision" FROM `moderation_flag`;--> statement-breakpoint
DROP TABLE `moderation_flag`;--> statement-breakpoint
ALTER TABLE `__new_moderation_flag` RENAME TO `moderation_flag`;--> statement-breakpoint
CREATE INDEX `moderation_flag_status_idx` ON `moderation_flag` (`status`,`created_at`);--> statement-breakpoint
CREATE INDEX `moderation_flag_family_idx` ON `moderation_flag` (`family_id`);--> statement-breakpoint
CREATE TABLE `__new_magic_polish_request` (
	`id` text PRIMARY KEY NOT NULL,
	`family_id` text NOT NULL,
	`book_id` text NOT NULL,
	`page_id` text NOT NULL,
	`feature` text DEFAULT 'magic_polish' NOT NULL,
	`source_asset_id` text,
	`requested_by_parent_user_id` text,
	`requested_by_child_profile_id` text,
	`style` text NOT NULL,
	`status` text NOT NULL,
	`attempts` integer DEFAULT 0 NOT NULL,
	`versions_saved` integer DEFAULT 0 NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	`finished_at` integer,
	`run_id` text,
	`lease_until` integer,
	FOREIGN KEY (`family_id`) REFERENCES `family`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`book_id`) REFERENCES `book`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`page_id`) REFERENCES `page`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`source_asset_id`) REFERENCES `asset`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`requested_by_parent_user_id`) REFERENCES `parent_user`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`requested_by_child_profile_id`) REFERENCES `child_profile`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "magic_polish_request_feature_check" CHECK("__new_magic_polish_request"."feature" in ('magic_polish', 'page_picture')),
	CONSTRAINT "magic_polish_request_source_check" CHECK("__new_magic_polish_request"."feature" <> 'magic_polish' OR "__new_magic_polish_request"."source_asset_id" IS NOT NULL),
	CONSTRAINT "magic_polish_request_style_check" CHECK("__new_magic_polish_request"."style" in ('close', 'balanced', 'storybook')),
	CONSTRAINT "magic_polish_request_status_check" CHECK("__new_magic_polish_request"."status" in ('queued', 'running', 'done', 'failed')),
	CONSTRAINT "magic_polish_request_one_requester_check" CHECK(("__new_magic_polish_request"."requested_by_parent_user_id" IS NULL) <> ("__new_magic_polish_request"."requested_by_child_profile_id" IS NULL)),
	CONSTRAINT "magic_polish_request_counts_check" CHECK("__new_magic_polish_request"."attempts" >= 0 AND "__new_magic_polish_request"."versions_saved" >= 0)
);
--> statement-breakpoint
INSERT INTO `__new_magic_polish_request`("id", "family_id", "book_id", "page_id", "feature", "source_asset_id", "requested_by_parent_user_id", "requested_by_child_profile_id", "style", "status", "attempts", "versions_saved", "created_at", "updated_at", "finished_at", "run_id", "lease_until") SELECT "id", "family_id", "book_id", "page_id", 'magic_polish', "source_asset_id", "requested_by_parent_user_id", "requested_by_child_profile_id", "style", "status", "attempts", "versions_saved", "created_at", "updated_at", "finished_at", "run_id", "lease_until" FROM `magic_polish_request`;--> statement-breakpoint
DROP TABLE `magic_polish_request`;--> statement-breakpoint
ALTER TABLE `__new_magic_polish_request` RENAME TO `magic_polish_request`;--> statement-breakpoint
CREATE INDEX `magic_polish_request_page_idx` ON `magic_polish_request` (`page_id`,`created_at`);--> statement-breakpoint
CREATE INDEX `magic_polish_request_family_idx` ON `magic_polish_request` (`family_id`);--> statement-breakpoint
CREATE INDEX `magic_polish_request_updated_idx` ON `magic_polish_request` (`updated_at`);--> statement-breakpoint
CREATE UNIQUE INDEX `magic_polish_request_one_open_unique` ON `magic_polish_request` (`page_id`,`feature`) WHERE "magic_polish_request"."status" in ('queued', 'running');
--> statement-breakpoint
-- The book credit triggers of migration 0044, unchanged: a page picture counts
-- while a page shows it, through `ai_version`, never through the log.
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
--> statement-breakpoint
-- The `ai_version` triggers of migration 0024, unchanged.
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
-- The `asset` triggers of migrations 0030 and 0038. Only the rule for a chosen
-- version the page shows is new (src/access/currentVersion.ts): a page picture
-- may stand on a page with no drawing.
CREATE TRIGGER `book_content_on_asset_moderation` AFTER UPDATE OF `moderation_status` ON `asset`
WHEN NEW.`book_id` IS NOT NULL
	AND (OLD.`moderation_status` IN ('unchecked', 'passed')) <> (NEW.`moderation_status` IN ('unchecked', 'passed'))
BEGIN
	UPDATE `book` SET `content_revision` = `content_revision` + 1, `status` = CASE WHEN `status` = 'approved' THEN 'review' ELSE `status` END
	WHERE `id` = NEW.`book_id` AND (
		EXISTS (SELECT 1 FROM `page` WHERE `page`.`book_id` = NEW.`book_id` AND `page`.`drawing_asset_id` = NEW.`id`)
		OR EXISTS (SELECT 1 FROM `cover` WHERE `cover`.`book_id` = NEW.`book_id` AND `cover`.`front_image_asset_id` = NEW.`id`)
		OR EXISTS (SELECT 1 FROM `ai_version` v JOIN `page` p ON p.`id` = v.`page_id`
			WHERE v.`asset_id` = NEW.`id` AND p.`book_id` = NEW.`book_id` AND v.`chosen_at` IS NOT NULL AND v.`source_asset_id` IS p.`drawing_asset_id`
				AND (v.`source_asset_id` IS NOT NULL OR v.`feature` = 'page_picture'))
	);
END;
--> statement-breakpoint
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
			WHERE v.`asset_id` = NEW.`id` AND p.`book_id` = NEW.`book_id` AND v.`chosen_at` IS NOT NULL AND v.`source_asset_id` IS p.`drawing_asset_id`
				AND (v.`source_asset_id` IS NOT NULL OR v.`feature` = 'page_picture'))
	);
END;
