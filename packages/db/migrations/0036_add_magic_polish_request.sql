CREATE TABLE `magic_polish_request` (
	`id` text PRIMARY KEY NOT NULL,
	`family_id` text NOT NULL,
	`book_id` text NOT NULL,
	`page_id` text NOT NULL,
	`source_asset_id` text NOT NULL,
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
	CONSTRAINT "magic_polish_request_style_check" CHECK("magic_polish_request"."style" in ('close', 'balanced', 'storybook')),
	CONSTRAINT "magic_polish_request_status_check" CHECK("magic_polish_request"."status" in ('queued', 'running', 'done', 'failed')),
	CONSTRAINT "magic_polish_request_one_requester_check" CHECK(("magic_polish_request"."requested_by_parent_user_id" IS NULL) <> ("magic_polish_request"."requested_by_child_profile_id" IS NULL)),
	CONSTRAINT "magic_polish_request_counts_check" CHECK("magic_polish_request"."attempts" >= 0 AND "magic_polish_request"."versions_saved" >= 0)
);
--> statement-breakpoint
CREATE INDEX `magic_polish_request_page_idx` ON `magic_polish_request` (`page_id`,`created_at`);--> statement-breakpoint
CREATE INDEX `magic_polish_request_family_idx` ON `magic_polish_request` (`family_id`);--> statement-breakpoint
CREATE INDEX `magic_polish_request_updated_idx` ON `magic_polish_request` (`updated_at`);--> statement-breakpoint
CREATE UNIQUE INDEX `magic_polish_request_one_open_unique` ON `magic_polish_request` (`page_id`) WHERE "magic_polish_request"."status" in ('queued', 'running');