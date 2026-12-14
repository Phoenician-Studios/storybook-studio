CREATE TABLE `withdrawal_deletion` (
	`id` text PRIMARY KEY NOT NULL,
	`family_id` text NOT NULL,
	`status` text DEFAULT 'scheduled' NOT NULL,
	`withdrawn_at` integer NOT NULL,
	`delete_after` integer NOT NULL,
	`first_reminder_at` integer,
	`final_reminder_at` integer,
	`cancelled_at` integer,
	`completed_at` integer,
	`done_notice_at` integer,
	`media_request_id` text,
	FOREIGN KEY (`family_id`) REFERENCES `family`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "withdrawal_deletion_status_check" CHECK("withdrawal_deletion"."status" in ('scheduled', 'cancelled', 'completed'))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `withdrawal_deletion_one_scheduled` ON `withdrawal_deletion` (`family_id`) WHERE "withdrawal_deletion"."status" = 'scheduled';--> statement-breakpoint
CREATE INDEX `withdrawal_deletion_due_idx` ON `withdrawal_deletion` (`status`,`delete_after`);--> statement-breakpoint
ALTER TABLE `family` ADD `legal_hold` integer DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE `media_deletion` ADD `family_id` text;