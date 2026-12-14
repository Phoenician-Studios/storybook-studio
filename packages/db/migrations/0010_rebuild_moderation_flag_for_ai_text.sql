-- SS-159: AI text moderation. Rebuilds moderation_flag (SQLite can't change a
-- CHECK in place) to add the AI text categories and the ai_feature column.
-- Safe to rebuild: no table has a foreign key to moderation_flag, so dropping
-- the old table cascades nothing. The copy sets ai_feature to NULL (drizzle-kit
-- generated a SELECT of the new column from the old table; fixed by hand).
PRAGMA foreign_keys=OFF;--> statement-breakpoint
CREATE TABLE `__new_moderation_flag` (
	`id` text PRIMARY KEY NOT NULL,
	`family_id` text NOT NULL,
	`book_id` text,
	`page_id` text,
	`asset_id` text,
	`source` text NOT NULL,
	`category` text NOT NULL,
	`ai_feature` text,
	`status` text DEFAULT 'open' NOT NULL,
	`resolved_by` text,
	`created_at` integer NOT NULL,
	`resolved_at` integer,
	FOREIGN KEY (`family_id`) REFERENCES `family`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`book_id`) REFERENCES `book`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`page_id`) REFERENCES `page`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`asset_id`) REFERENCES `asset`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "moderation_flag_source_check" CHECK("__new_moderation_flag"."source" in ('text_filter', 'image_moderation', 'ai_output', 'user_report', 'staff')),
	CONSTRAINT "moderation_flag_category_check" CHECK("__new_moderation_flag"."category" in ('personal_info', 'profanity', 'unsafe_image', 'fan_art', 'abuse_disclosure', 'other', 'sexual_content', 'violence', 'self_harm', 'hate', 'dangerous_activity', 'grooming')),
	CONSTRAINT "moderation_flag_status_check" CHECK("__new_moderation_flag"."status" in ('open', 'resolved', 'dismissed')),
	CONSTRAINT "moderation_flag_ai_feature_check" CHECK("__new_moderation_flag"."ai_feature" in ('story_coach', 'word_helper', 'read_aloud', 'magic_polish'))
);
--> statement-breakpoint
INSERT INTO `__new_moderation_flag`("id", "family_id", "book_id", "page_id", "asset_id", "source", "category", "ai_feature", "status", "resolved_by", "created_at", "resolved_at") SELECT "id", "family_id", "book_id", "page_id", "asset_id", "source", "category", NULL, "status", "resolved_by", "created_at", "resolved_at" FROM `moderation_flag`;--> statement-breakpoint
DROP TABLE `moderation_flag`;--> statement-breakpoint
ALTER TABLE `__new_moderation_flag` RENAME TO `moderation_flag`;--> statement-breakpoint
PRAGMA foreign_keys=ON;--> statement-breakpoint
CREATE INDEX `moderation_flag_status_idx` ON `moderation_flag` (`status`,`created_at`);--> statement-breakpoint
CREATE INDEX `moderation_flag_family_idx` ON `moderation_flag` (`family_id`);