CREATE TABLE `grown_up_attempt` (
	`id` text PRIMARY KEY NOT NULL,
	`parent_user_id` text NOT NULL,
	`kind` text NOT NULL,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`parent_user_id`) REFERENCES `parent_user`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "grown_up_attempt_kind_check" CHECK("grown_up_attempt"."kind" in ('pin', 'password'))
);
--> statement-breakpoint
CREATE INDEX `grown_up_attempt_parent_idx` ON `grown_up_attempt` (`parent_user_id`,`kind`,`created_at`);--> statement-breakpoint
CREATE TABLE `grown_up_unlock` (
	`id` text PRIMARY KEY NOT NULL,
	`auth_session_id` text NOT NULL,
	`parent_user_id` text NOT NULL,
	`family_id` text NOT NULL,
	`expires_at` integer NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`auth_session_id`) REFERENCES `auth_session`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`parent_user_id`) REFERENCES `parent_user`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`family_id`) REFERENCES `family`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `grown_up_unlock_auth_session_id_unique` ON `grown_up_unlock` (`auth_session_id`);--> statement-breakpoint
CREATE INDEX `grown_up_unlock_parent_idx` ON `grown_up_unlock` (`parent_user_id`);