CREATE TABLE `ai_quota_window` (
	`id` text PRIMARY KEY NOT NULL,
	`family_id` text NOT NULL,
	`child_profile_id` text,
	`scope` text NOT NULL,
	`subject_id` text NOT NULL,
	`window_start` integer NOT NULL,
	`units` integer NOT NULL,
	FOREIGN KEY (`family_id`) REFERENCES `family`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`child_profile_id`) REFERENCES `child_profile`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "ai_quota_window_scope_check" CHECK("ai_quota_window"."scope" in ('family', 'child')),
	CONSTRAINT "ai_quota_window_units_check" CHECK("ai_quota_window"."units" >= 0),
	CONSTRAINT "ai_quota_window_subject_check" CHECK(("ai_quota_window"."scope" = 'family' AND "ai_quota_window"."subject_id" = "ai_quota_window"."family_id" AND "ai_quota_window"."child_profile_id" IS NULL) OR ("ai_quota_window"."scope" = 'child' AND "ai_quota_window"."subject_id" = "ai_quota_window"."child_profile_id"))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `ai_quota_window_subject_idx` ON `ai_quota_window` (`scope`,`subject_id`,`window_start`);--> statement-breakpoint
CREATE INDEX `ai_quota_window_start_idx` ON `ai_quota_window` (`window_start`);