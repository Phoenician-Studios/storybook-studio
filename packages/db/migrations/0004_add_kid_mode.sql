CREATE TABLE `child_session` (
	`id` text PRIMARY KEY NOT NULL,
	`auth_session_id` text NOT NULL,
	`family_id` text NOT NULL,
	`child_profile_id` text,
	`child_signed_in_at` integer,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`auth_session_id`) REFERENCES `auth_session`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`family_id`) REFERENCES `family`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`child_profile_id`) REFERENCES `child_profile`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE UNIQUE INDEX `child_session_auth_session_id_unique` ON `child_session` (`auth_session_id`);--> statement-breakpoint
CREATE INDEX `child_session_family_idx` ON `child_session` (`family_id`);--> statement-breakpoint
CREATE TABLE `child_sign_in_attempt` (
	`id` text PRIMARY KEY NOT NULL,
	`child_profile_id` text NOT NULL,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`child_profile_id`) REFERENCES `child_profile`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `child_sign_in_attempt_child_idx` ON `child_sign_in_attempt` (`child_profile_id`,`created_at`);