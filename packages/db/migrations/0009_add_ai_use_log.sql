CREATE TABLE `ai_use_log` (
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
	CONSTRAINT "ai_use_log_feature_check" CHECK("ai_use_log"."feature" in ('story_coach', 'word_helper', 'read_aloud', 'magic_polish')),
	CONSTRAINT "ai_use_log_actor_type_check" CHECK("ai_use_log"."actor_type" in ('parent', 'child')),
	CONSTRAINT "ai_use_log_actor_check" CHECK(("ai_use_log"."actor_type" = 'child' AND "ai_use_log"."child_profile_id" IS NOT NULL) OR ("ai_use_log"."actor_type" = 'parent' AND "ai_use_log"."child_profile_id" IS NULL))
);
--> statement-breakpoint
CREATE INDEX `ai_use_log_book_idx` ON `ai_use_log` (`book_id`,`occurred_at`);--> statement-breakpoint
CREATE INDEX `ai_use_log_page_idx` ON `ai_use_log` (`page_id`);--> statement-breakpoint
CREATE INDEX `ai_use_log_child_idx` ON `ai_use_log` (`child_profile_id`);