CREATE TABLE `waitlist_entry` (
	`id` text PRIMARY KEY NOT NULL,
	`email` text NOT NULL,
	`adult_attested_at` integer NOT NULL,
	`created_at` integer NOT NULL,
	`confirmed_at` integer,
	`confirm_token_hash` text,
	`confirm_expires_at` integer,
	`leave_token_hash` text,
	`emails_sent` integer DEFAULT 0 NOT NULL,
	`email_window_started_at` integer NOT NULL,
	CONSTRAINT "waitlist_entry_email_lower_check" CHECK("waitlist_entry"."email" = lower("waitlist_entry"."email"))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `waitlist_entry_email_idx` ON `waitlist_entry` (`email`);--> statement-breakpoint
CREATE INDEX `waitlist_entry_created_idx` ON `waitlist_entry` (`created_at`);--> statement-breakpoint
CREATE INDEX `waitlist_entry_confirmed_idx` ON `waitlist_entry` (`confirmed_at`);