CREATE TABLE `staff_view_page` (
	`id` text PRIMARY KEY NOT NULL,
	`view_id` text NOT NULL,
	`path` text NOT NULL,
	`viewed_at` integer NOT NULL,
	FOREIGN KEY (`view_id`) REFERENCES `staff_view_session`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "staff_view_page_path_check" CHECK(length("staff_view_page"."path") BETWEEN 1 AND 300 AND substr("staff_view_page"."path", 1, 1) = '/')
);
--> statement-breakpoint
CREATE INDEX `staff_view_page_view_idx` ON `staff_view_page` (`view_id`);--> statement-breakpoint
CREATE TABLE `staff_view_session` (
	`id` text PRIMARY KEY NOT NULL,
	`staff_user_id` text NOT NULL,
	`staff_handle` text NOT NULL,
	`staff_session_id` text NOT NULL,
	`family_id` text NOT NULL,
	`parent_user_id` text NOT NULL,
	`child_profile_id` text,
	`reason` text NOT NULL,
	`token_hash` text,
	`started_at` integer NOT NULL,
	`ended_at` integer,
	`end_reason` text,
	CONSTRAINT "staff_view_session_end_reason_check" CHECK("staff_view_session"."end_reason" in ('exit', 'replaced', 'staff_session_ended')),
	CONSTRAINT "staff_view_session_reason_check" CHECK(length("staff_view_session"."reason") BETWEEN 10 AND 500),
	CONSTRAINT "staff_view_session_state_check" CHECK(("staff_view_session"."ended_at" IS NULL AND "staff_view_session"."end_reason" IS NULL AND "staff_view_session"."token_hash" IS NOT NULL) OR ("staff_view_session"."ended_at" IS NOT NULL AND "staff_view_session"."end_reason" IS NOT NULL AND "staff_view_session"."token_hash" IS NULL))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `staff_view_session_token_hash_unique` ON `staff_view_session` (`token_hash`);--> statement-breakpoint
CREATE INDEX `staff_view_session_staff_session_idx` ON `staff_view_session` (`staff_session_id`);--> statement-breakpoint
CREATE INDEX `staff_view_session_ended_idx` ON `staff_view_session` (`ended_at`);