CREATE TABLE `paper_drawing` (
	`id` text PRIMARY KEY NOT NULL,
	`family_id` text NOT NULL,
	`book_id` text NOT NULL,
	`raw_asset_id` text,
	`original_asset_id` text,
	`cleaned_asset_id` text,
	`child_profile_id` text,
	`created_at` integer NOT NULL,
	`processed_at` integer,
	FOREIGN KEY (`family_id`) REFERENCES `family`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`book_id`) REFERENCES `book`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`raw_asset_id`) REFERENCES `asset`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`original_asset_id`) REFERENCES `asset`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`cleaned_asset_id`) REFERENCES `asset`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`child_profile_id`) REFERENCES `child_profile`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `paper_drawing_raw_asset_id_unique` ON `paper_drawing` (`raw_asset_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `paper_drawing_original_asset_id_unique` ON `paper_drawing` (`original_asset_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `paper_drawing_cleaned_asset_id_unique` ON `paper_drawing` (`cleaned_asset_id`);--> statement-breakpoint
CREATE INDEX `paper_drawing_book_idx` ON `paper_drawing` (`book_id`,`created_at`);--> statement-breakpoint
CREATE INDEX `paper_drawing_child_idx` ON `paper_drawing` (`child_profile_id`);