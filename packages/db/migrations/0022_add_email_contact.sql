CREATE TABLE `email_contact` (
	`id` text PRIMARY KEY NOT NULL,
	`email` text NOT NULL,
	`provider` text NOT NULL,
	`last_emailed_at` integer NOT NULL,
	`delete_requested_at` integer,
	`attempts` integer DEFAULT 0 NOT NULL,
	`last_attempt_at` integer,
	`last_error_code` text,
	CONSTRAINT "email_contact_provider_check" CHECK("email_contact"."provider" in ('plunk')),
	CONSTRAINT "email_contact_email_lower_check" CHECK("email_contact"."email" = lower("email_contact"."email"))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `email_contact_email_idx` ON `email_contact` (`email`);--> statement-breakpoint
CREATE INDEX `email_contact_last_emailed_idx` ON `email_contact` (`last_emailed_at`);