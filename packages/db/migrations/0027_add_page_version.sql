-- SS-76: page version history. The `version` table (0000) was never used: no
-- code read or wrote it, and nothing references it. `page_version` replaces it.
DROP TABLE `version`;--> statement-breakpoint
CREATE TABLE `page_version` (
	`id` text PRIMARY KEY NOT NULL,
	`family_id` text NOT NULL,
	`book_id` text NOT NULL,
	`page_id` text NOT NULL,
	`reason` text NOT NULL,
	`text` text NOT NULL,
	`layout` text NOT NULL,
	`drawing_asset_id` text,
	`writer_contributor_id` text,
	`illustrator_contributor_id` text,
	`saved_at` integer NOT NULL,
	FOREIGN KEY (`family_id`) REFERENCES `family`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`book_id`) REFERENCES `book`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`page_id`) REFERENCES `page`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`drawing_asset_id`) REFERENCES `asset`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`writer_contributor_id`) REFERENCES `contributor`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`illustrator_contributor_id`) REFERENCES `contributor`(`id`) ON UPDATE no action ON DELETE set null,
	CONSTRAINT "page_version_reason_check" CHECK("page_version"."reason" in ('edit', 'before_ai', 'before_restore')),
	CONSTRAINT "page_version_layout_check" CHECK("page_version"."layout" in ('full_bleed', 'picture_top', 'text_only', 'spread'))
);
--> statement-breakpoint
CREATE INDEX `page_version_page_idx` ON `page_version` (`page_id`,`saved_at`);--> statement-breakpoint
CREATE INDEX `page_version_family_idx` ON `page_version` (`family_id`,`saved_at`);--> statement-breakpoint
CREATE INDEX `page_version_drawing_idx` ON `page_version` (`drawing_asset_id`);