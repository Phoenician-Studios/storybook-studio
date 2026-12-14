CREATE TABLE `data_export` (
	`id` text PRIMARY KEY NOT NULL,
	`family_id` text NOT NULL,
	`r2_key` text NOT NULL,
	`byte_size` integer NOT NULL,
	`created_at` integer NOT NULL,
	`expires_at` integer NOT NULL,
	`downloaded_at` integer,
	FOREIGN KEY (`family_id`) REFERENCES `family`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "data_export_byte_size_check" CHECK("data_export"."byte_size" > 0)
);
--> statement-breakpoint
CREATE UNIQUE INDEX `data_export_r2_key_unique` ON `data_export` (`r2_key`);--> statement-breakpoint
CREATE INDEX `data_export_family_idx` ON `data_export` (`family_id`);--> statement-breakpoint
CREATE INDEX `data_export_expires_idx` ON `data_export` (`expires_at`);