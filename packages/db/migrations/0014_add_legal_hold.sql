CREATE TABLE `legal_hold` (
	`id` text PRIMARY KEY NOT NULL,
	`family_id` text,
	`reason_code` text NOT NULL,
	`set_by` text NOT NULL,
	`set_at` integer NOT NULL,
	`expires_at` integer NOT NULL,
	`cleared_at` integer,
	`cleared_by` text,
	`clear_reason` text,
	FOREIGN KEY (`family_id`) REFERENCES `family`(`id`) ON UPDATE no action ON DELETE set null,
	CONSTRAINT "legal_hold_reason_code_check" CHECK("legal_hold"."reason_code" in ('ncmec_report', 'law_enforcement_request', 'abuse_investigation', 'litigation')),
	CONSTRAINT "legal_hold_clear_reason_check" CHECK("legal_hold"."clear_reason" in ('set_in_error', 'matter_closed', 'released_by_authority', 'expired')),
	CONSTRAINT "legal_hold_expiry_check" CHECK("legal_hold"."expires_at" > "legal_hold"."set_at"),
	CONSTRAINT "legal_hold_cleared_check" CHECK(("legal_hold"."cleared_at" IS NULL AND "legal_hold"."cleared_by" IS NULL AND "legal_hold"."clear_reason" IS NULL) OR ("legal_hold"."cleared_at" IS NOT NULL AND "legal_hold"."cleared_by" IS NOT NULL AND "legal_hold"."clear_reason" IS NOT NULL))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `legal_hold_active_idx` ON `legal_hold` (`family_id`,`reason_code`) WHERE "legal_hold"."cleared_at" IS NULL;--> statement-breakpoint
CREATE INDEX `legal_hold_expiry_idx` ON `legal_hold` (`cleared_at`,`expires_at`);--> statement-breakpoint
CREATE INDEX `legal_hold_family_idx` ON `legal_hold` (`family_id`);--> statement-breakpoint
CREATE TABLE `legal_hold_event` (
	`id` text PRIMARY KEY NOT NULL,
	`legal_hold_id` text NOT NULL,
	`family_id` text,
	`occurred_at` integer NOT NULL,
	`kind` text NOT NULL,
	`actor_type` text NOT NULL,
	`actor_id` text NOT NULL,
	`reason_code` text NOT NULL,
	`expires_at` integer NOT NULL,
	`previous_expires_at` integer,
	`family_held_before` integer NOT NULL,
	`family_held_after` integer NOT NULL,
	`clear_reason` text,
	FOREIGN KEY (`legal_hold_id`) REFERENCES `legal_hold`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`family_id`) REFERENCES `family`(`id`) ON UPDATE no action ON DELETE set null,
	CONSTRAINT "legal_hold_event_kind_check" CHECK("legal_hold_event"."kind" in ('set', 'extended', 'cleared', 'expired')),
	CONSTRAINT "legal_hold_event_actor_type_check" CHECK("legal_hold_event"."actor_type" in ('staff', 'system')),
	CONSTRAINT "legal_hold_event_reason_code_check" CHECK("legal_hold_event"."reason_code" in ('ncmec_report', 'law_enforcement_request', 'abuse_investigation', 'litigation')),
	CONSTRAINT "legal_hold_event_clear_reason_check" CHECK("legal_hold_event"."clear_reason" in ('set_in_error', 'matter_closed', 'released_by_authority', 'expired'))
);
--> statement-breakpoint
CREATE INDEX `legal_hold_event_hold_idx` ON `legal_hold_event` (`legal_hold_id`,`occurred_at`);--> statement-breakpoint
CREATE INDEX `legal_hold_event_family_idx` ON `legal_hold_event` (`family_id`,`occurred_at`);