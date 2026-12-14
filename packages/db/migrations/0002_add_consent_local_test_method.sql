PRAGMA foreign_keys=OFF;--> statement-breakpoint
CREATE TABLE `__new_consent_record` (
	`id` text PRIMARY KEY NOT NULL,
	`family_id` text NOT NULL,
	`parent_user_id` text,
	`child_profile_id` text,
	`purpose` text NOT NULL,
	`action` text NOT NULL,
	`method` text,
	`notice_version` text NOT NULL,
	`recorded_at` integer NOT NULL,
	FOREIGN KEY (`family_id`) REFERENCES `family`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`parent_user_id`) REFERENCES `parent_user`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`child_profile_id`) REFERENCES `child_profile`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "consent_record_purpose_check" CHECK("__new_consent_record"."purpose" in ('vpc', 'ai_features', 'narration', 'gallery', 'co_authors', 'share_links', 'analytics')),
	CONSTRAINT "consent_record_action_check" CHECK("__new_consent_record"."action" in ('granted', 'revoked')),
	CONSTRAINT "consent_record_method_check" CHECK("__new_consent_record"."method" in ('card_check', 'id_check', 'knowledge_based', 'text_plus', 'consent_vendor', 'local_test')),
	CONSTRAINT "consent_record_vpc_method_check" CHECK("__new_consent_record"."purpose" <> 'vpc' OR "__new_consent_record"."action" <> 'granted' OR "__new_consent_record"."method" IS NOT NULL)
);
--> statement-breakpoint
INSERT INTO `__new_consent_record`("id", "family_id", "parent_user_id", "child_profile_id", "purpose", "action", "method", "notice_version", "recorded_at") SELECT "id", "family_id", "parent_user_id", "child_profile_id", "purpose", "action", "method", "notice_version", "recorded_at" FROM `consent_record`;--> statement-breakpoint
DROP TABLE `consent_record`;--> statement-breakpoint
ALTER TABLE `__new_consent_record` RENAME TO `consent_record`;--> statement-breakpoint
PRAGMA foreign_keys=ON;--> statement-breakpoint
CREATE INDEX `consent_record_lookup_idx` ON `consent_record` (`family_id`,`child_profile_id`,`purpose`,`recorded_at`);