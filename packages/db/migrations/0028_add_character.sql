CREATE TABLE `character` (
	`id` text PRIMARY KEY NOT NULL,
	`family_id` text NOT NULL,
	`asset_id` text NOT NULL,
	`child_profile_id` text,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`family_id`) REFERENCES `family`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`asset_id`) REFERENCES `asset`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`child_profile_id`) REFERENCES `child_profile`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `character_asset_id_unique` ON `character` (`asset_id`);--> statement-breakpoint
CREATE INDEX `character_family_idx` ON `character` (`family_id`,`created_at`);--> statement-breakpoint
CREATE INDEX `character_child_idx` ON `character` (`child_profile_id`);