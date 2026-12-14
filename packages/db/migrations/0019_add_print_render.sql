-- SS-97 (0019; 0018 is SS-173): print rendering. Rebuilds print_job (SQLite
-- can't change a CHECK in place) to add the `rendered` status, and adds
-- cover_pdf_asset_id (the cover PDF; pdf_asset_id is the interior),
-- rendered_at and delivered_at (the print files' retention clock). Safe to
-- rebuild: no table has a foreign key to print_job, so dropping the old table
-- cascades nothing even though D1 ignores PRAGMA foreign_keys=OFF. The new
-- columns are NULL for existing rows (drizzle-kit generated a SELECT of the
-- new columns from the old table; fixed by hand, as in 0010).
PRAGMA foreign_keys=OFF;--> statement-breakpoint
CREATE TABLE `__new_print_job` (
	`id` text PRIMARY KEY NOT NULL,
	`order_item_id` text NOT NULL,
	`vendor` text NOT NULL,
	`vendor_id` text,
	`status` text DEFAULT 'queued' NOT NULL,
	`pdf_asset_id` text,
	`cover_pdf_asset_id` text,
	`rendered_at` integer,
	`carrier` text,
	`tracking_number` text,
	`tracking_url` text,
	`shipped_at` integer,
	`delivered_at` integer,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`order_item_id`) REFERENCES `order_item`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`pdf_asset_id`) REFERENCES `asset`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`cover_pdf_asset_id`) REFERENCES `asset`(`id`) ON UPDATE no action ON DELETE set null,
	CONSTRAINT "print_job_status_check" CHECK("__new_print_job"."status" in ('queued', 'rendering', 'rendered', 'preflight_failed', 'submitted', 'in_production', 'shipped', 'delivered', 'failed', 'cancelled'))
);
--> statement-breakpoint
INSERT INTO `__new_print_job`("id", "order_item_id", "vendor", "vendor_id", "status", "pdf_asset_id", "cover_pdf_asset_id", "rendered_at", "carrier", "tracking_number", "tracking_url", "shipped_at", "delivered_at", "created_at", "updated_at") SELECT "id", "order_item_id", "vendor", "vendor_id", "status", "pdf_asset_id", NULL, NULL, "carrier", "tracking_number", "tracking_url", "shipped_at", NULL, "created_at", "updated_at" FROM `print_job`;--> statement-breakpoint
DROP TABLE `print_job`;--> statement-breakpoint
ALTER TABLE `__new_print_job` RENAME TO `print_job`;--> statement-breakpoint
PRAGMA foreign_keys=ON;--> statement-breakpoint
CREATE INDEX `print_job_order_item_idx` ON `print_job` (`order_item_id`);--> statement-breakpoint
CREATE INDEX `print_job_vendor_idx` ON `print_job` (`vendor`,`vendor_id`);