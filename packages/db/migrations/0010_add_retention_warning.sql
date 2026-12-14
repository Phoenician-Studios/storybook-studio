CREATE TABLE `retention_warning` (
	`id` text PRIMARY KEY NOT NULL,
	`family_id` text NOT NULL,
	`book_id` text,
	`kind` text NOT NULL,
	`stage` text NOT NULL,
	`recorded_at` integer NOT NULL,
	`deletes_after` integer NOT NULL,
	`emailed_at` integer,
	FOREIGN KEY (`family_id`) REFERENCES `family`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`book_id`) REFERENCES `book`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "retention_warning_kind_check" CHECK("retention_warning"."kind" in ('untouched_draft', 'inactive_account')),
	CONSTRAINT "retention_warning_stage_check" CHECK("retention_warning"."stage" in ('draft_11_months', 'account_60_days', 'account_30_days')),
	CONSTRAINT "retention_warning_book_check" CHECK(("retention_warning"."kind" = 'untouched_draft') = ("retention_warning"."book_id" is not null))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `retention_warning_book_stage_unique` ON `retention_warning` (`book_id`,`stage`) WHERE "retention_warning"."book_id" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX `retention_warning_family_stage_unique` ON `retention_warning` (`family_id`,`stage`) WHERE "retention_warning"."book_id" is null;--> statement-breakpoint
CREATE INDEX `retention_warning_family_idx` ON `retention_warning` (`family_id`);--> statement-breakpoint
CREATE INDEX `retention_warning_outbox_idx` ON `retention_warning` (`emailed_at`);--> statement-breakpoint
ALTER TABLE `parent_user` ADD `last_signed_in_at` integer;--> statement-breakpoint
-- SS-115: backfill from the sessions on record, the only sign-in evidence for existing parents.
UPDATE `parent_user` SET `last_signed_in_at` = (SELECT max(`created_at`) FROM `auth_session` WHERE `auth_session`.`parent_user_id` = `parent_user`.`id`);