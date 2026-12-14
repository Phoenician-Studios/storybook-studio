CREATE TABLE `staff_auth_account` (
	`id` text PRIMARY KEY NOT NULL,
	`staff_user_id` text NOT NULL,
	`account_id` text NOT NULL,
	`provider_id` text NOT NULL,
	`access_token` text,
	`refresh_token` text,
	`id_token` text,
	`access_token_expires_at` integer,
	`refresh_token_expires_at` integer,
	`scope` text,
	`password` text,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`staff_user_id`) REFERENCES `staff_user`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `staff_auth_account_user_idx` ON `staff_auth_account` (`staff_user_id`);--> statement-breakpoint
CREATE TABLE `staff_auth_event` (
	`id` text PRIMARY KEY NOT NULL,
	`staff_user_id` text,
	`staff_handle` text,
	`kind` text NOT NULL,
	`method` text,
	`by_handle` text,
	`occurred_at` integer NOT NULL,
	CONSTRAINT "staff_auth_event_kind_check" CHECK("staff_auth_event"."kind" in ('sign_in', 'sign_out', 'password_failed', 'second_factor_failed', 'locked_out', 'account_created', 'enrollment_reissued', 'enrolled', 'disabled', 'removed', 'expired_removed')),
	CONSTRAINT "staff_auth_event_method_check" CHECK("staff_auth_event"."method" in ('totp', 'recovery_code'))
);
--> statement-breakpoint
CREATE INDEX `staff_auth_event_user_idx` ON `staff_auth_event` (`staff_user_id`,`kind`,`occurred_at`);--> statement-breakpoint
CREATE INDEX `staff_auth_event_occurred_idx` ON `staff_auth_event` (`occurred_at`);--> statement-breakpoint
CREATE TABLE `staff_auth_session` (
	`id` text PRIMARY KEY NOT NULL,
	`staff_user_id` text NOT NULL,
	`token` text NOT NULL,
	`expires_at` integer NOT NULL,
	`ip_address` text,
	`user_agent` text,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`staff_user_id`) REFERENCES `staff_user`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `staff_auth_session_token_unique` ON `staff_auth_session` (`token`);--> statement-breakpoint
CREATE INDEX `staff_auth_session_user_idx` ON `staff_auth_session` (`staff_user_id`);--> statement-breakpoint
CREATE INDEX `staff_auth_session_expires_idx` ON `staff_auth_session` (`expires_at`);--> statement-breakpoint
CREATE TABLE `staff_auth_verification` (
	`id` text PRIMARY KEY NOT NULL,
	`identifier` text NOT NULL,
	`value` text NOT NULL,
	`expires_at` integer NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `staff_auth_verification_identifier_idx` ON `staff_auth_verification` (`identifier`);--> statement-breakpoint
CREATE INDEX `staff_auth_verification_expires_idx` ON `staff_auth_verification` (`expires_at`);--> statement-breakpoint
CREATE TABLE `staff_enrollment` (
	`id` text PRIMARY KEY NOT NULL,
	`staff_user_id` text NOT NULL,
	`token_hash` text NOT NULL,
	`pending_secret` text,
	`expires_at` integer NOT NULL,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`staff_user_id`) REFERENCES `staff_user`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `staff_enrollment_staff_user_id_unique` ON `staff_enrollment` (`staff_user_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `staff_enrollment_token_hash_unique` ON `staff_enrollment` (`token_hash`);--> statement-breakpoint
CREATE INDEX `staff_enrollment_expires_idx` ON `staff_enrollment` (`expires_at`);--> statement-breakpoint
CREATE TABLE `staff_two_factor` (
	`id` text PRIMARY KEY NOT NULL,
	`staff_user_id` text NOT NULL,
	`secret` text NOT NULL,
	`backup_codes` text NOT NULL,
	`verified` integer DEFAULT true NOT NULL,
	`failed_verification_count` integer DEFAULT 0 NOT NULL,
	`locked_until` integer,
	FOREIGN KEY (`staff_user_id`) REFERENCES `staff_user`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `staff_two_factor_staff_user_id_unique` ON `staff_two_factor` (`staff_user_id`);--> statement-breakpoint
CREATE INDEX `staff_two_factor_secret_idx` ON `staff_two_factor` (`secret`);--> statement-breakpoint
CREATE TABLE `staff_user` (
	`id` text PRIMARY KEY NOT NULL,
	`handle` text NOT NULL,
	`name` text NOT NULL,
	`email` text NOT NULL,
	`email_verified` integer DEFAULT true NOT NULL,
	`image` text,
	`role` text DEFAULT 'admin' NOT NULL,
	`two_factor_enabled` integer DEFAULT false NOT NULL,
	`disabled_at` integer,
	`last_signed_in_at` integer,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	CONSTRAINT "staff_user_role_check" CHECK("staff_user"."role" in ('admin')),
	CONSTRAINT "staff_user_handle_check" CHECK(length("staff_user"."handle") BETWEEN 3 AND 32 AND "staff_user"."handle" = lower("staff_user"."handle")),
	CONSTRAINT "staff_user_name_check" CHECK("staff_user"."name" = "staff_user"."handle"),
	CONSTRAINT "staff_user_image_check" CHECK("staff_user"."image" IS NULL)
);
--> statement-breakpoint
CREATE UNIQUE INDEX `staff_user_handle_unique` ON `staff_user` (`handle`);--> statement-breakpoint
CREATE UNIQUE INDEX `staff_user_email_unique` ON `staff_user` (`email`);