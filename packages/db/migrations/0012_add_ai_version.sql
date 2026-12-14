CREATE TABLE `ai_version` (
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
	CONSTRAINT "ai_version_slot_check" CHECK("ai_version"."slot" in ('drawing')),
	CONSTRAINT "ai_version_feature_check" CHECK("ai_version"."feature" in ('magic_polish')),
	CONSTRAINT "ai_version_not_its_own_source_check" CHECK("ai_version"."asset_id" <> "ai_version"."source_asset_id")
);
--> statement-breakpoint
CREATE UNIQUE INDEX `ai_version_asset_id_unique` ON `ai_version` (`asset_id`);--> statement-breakpoint
CREATE INDEX `ai_version_page_idx` ON `ai_version` (`page_id`,`slot`);--> statement-breakpoint
CREATE INDEX `ai_version_book_idx` ON `ai_version` (`book_id`);--> statement-breakpoint
CREATE INDEX `ai_version_idle_idx` ON `ai_version` (`idle_since`);--> statement-breakpoint
CREATE INDEX `ai_version_source_idx` ON `ai_version` (`source_asset_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `ai_version_one_chosen_unique` ON `ai_version` (`page_id`,`slot`) WHERE "ai_version"."chosen_at" is not null;