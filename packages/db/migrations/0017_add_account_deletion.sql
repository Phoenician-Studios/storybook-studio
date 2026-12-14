CREATE TABLE `account_deletion` (
	`id` text PRIMARY KEY NOT NULL,
	`family_id` text NOT NULL,
	`status` text DEFAULT 'pending' NOT NULL,
	`requested_at` integer NOT NULL,
	`completed_at` integer,
	FOREIGN KEY (`family_id`) REFERENCES `family`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "account_deletion_status_check" CHECK("account_deletion"."status" in ('pending', 'completed'))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `account_deletion_one_per_family` ON `account_deletion` (`family_id`);--> statement-breakpoint
CREATE INDEX `account_deletion_status_idx` ON `account_deletion` (`status`,`completed_at`);