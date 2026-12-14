CREATE TABLE `media_deletion` (
	`r2_key` text PRIMARY KEY NOT NULL,
	`request_id` text NOT NULL,
	`requested_at` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `media_deletion_request_idx` ON `media_deletion` (`request_id`);--> statement-breakpoint
CREATE INDEX `media_deletion_requested_idx` ON `media_deletion` (`requested_at`);