CREATE TABLE `address` (
	`id` text PRIMARY KEY NOT NULL,
	`family_id` text NOT NULL,
	`created_by_parent_user_id` text,
	`recipient_name` text NOT NULL,
	`line1` text NOT NULL,
	`line2` text,
	`city` text NOT NULL,
	`region` text NOT NULL,
	`postal_code` text NOT NULL,
	`country` text DEFAULT 'US' NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`family_id`) REFERENCES `family`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`created_by_parent_user_id`) REFERENCES `parent_user`(`id`) ON UPDATE no action ON DELETE set null,
	CONSTRAINT "address_country_check" CHECK(length("address"."country") = 2)
);
--> statement-breakpoint
CREATE INDEX `address_family_idx` ON `address` (`family_id`);--> statement-breakpoint
CREATE TABLE `asset` (
	`id` text PRIMARY KEY NOT NULL,
	`family_id` text NOT NULL,
	`book_id` text,
	`kind` text NOT NULL,
	`status` text DEFAULT 'pending' NOT NULL,
	`r2_key` text NOT NULL,
	`content_type` text NOT NULL,
	`byte_size` integer,
	`created_by_parent_user_id` text,
	`created_by_child_profile_id` text,
	`delete_after` integer,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`family_id`) REFERENCES `family`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`book_id`) REFERENCES `book`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`created_by_parent_user_id`) REFERENCES `parent_user`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`created_by_child_profile_id`) REFERENCES `child_profile`(`id`) ON UPDATE no action ON DELETE set null,
	CONSTRAINT "asset_kind_check" CHECK("asset"."kind" in ('drawing', 'upload', 'narration', 'cover_image', 'author_image', 'snapshot', 'print_pdf')),
	CONSTRAINT "asset_status_check" CHECK("asset"."status" in ('pending', 'ready')),
	CONSTRAINT "asset_byte_size_check" CHECK("asset"."byte_size" is null or "asset"."byte_size" >= 0)
);
--> statement-breakpoint
CREATE UNIQUE INDEX `asset_r2_key_unique` ON `asset` (`r2_key`);--> statement-breakpoint
CREATE INDEX `asset_family_idx` ON `asset` (`family_id`);--> statement-breakpoint
CREATE INDEX `asset_book_idx` ON `asset` (`book_id`);--> statement-breakpoint
CREATE INDEX `asset_delete_after_idx` ON `asset` (`delete_after`);--> statement-breakpoint
CREATE TABLE `audit_log` (
	`id` text PRIMARY KEY NOT NULL,
	`occurred_at` integer NOT NULL,
	`family_id` text,
	`actor_type` text NOT NULL,
	`actor_id` text,
	`action` text NOT NULL,
	`resource_type` text NOT NULL,
	`resource_id` text,
	`metadata` text,
	FOREIGN KEY (`family_id`) REFERENCES `family`(`id`) ON UPDATE no action ON DELETE set null,
	CONSTRAINT "audit_log_actor_type_check" CHECK("audit_log"."actor_type" in ('parent', 'child', 'staff', 'system'))
);
--> statement-breakpoint
CREATE INDEX `audit_log_family_idx` ON `audit_log` (`family_id`,`occurred_at`);--> statement-breakpoint
CREATE INDEX `audit_log_occurred_idx` ON `audit_log` (`occurred_at`);--> statement-breakpoint
CREATE TABLE `book` (
	`id` text PRIMARY KEY NOT NULL,
	`family_id` text NOT NULL,
	`title` text DEFAULT '' NOT NULL,
	`mode` text NOT NULL,
	`status` text DEFAULT 'draft' NOT NULL,
	`last_edited_at` integer NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`family_id`) REFERENCES `family`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "book_mode_check" CHECK("book"."mode" in ('kid', 'parent', 'co')),
	CONSTRAINT "book_status_check" CHECK("book"."status" in ('draft', 'review', 'approved', 'printed'))
);
--> statement-breakpoint
CREATE INDEX `book_family_idx` ON `book` (`family_id`);--> statement-breakpoint
CREATE INDEX `book_status_last_edited_idx` ON `book` (`status`,`last_edited_at`);--> statement-breakpoint
CREATE TABLE `child_profile` (
	`id` text PRIMARY KEY NOT NULL,
	`family_id` text NOT NULL,
	`nickname` text NOT NULL,
	`age_band` text NOT NULL,
	`avatar` text NOT NULL,
	`pin_hash` text NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`family_id`) REFERENCES `family`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "child_profile_age_band_check" CHECK("child_profile"."age_band" in ('5-8', '9-12')),
	CONSTRAINT "child_profile_nickname_length_check" CHECK(length("child_profile"."nickname") between 1 and 30)
);
--> statement-breakpoint
CREATE INDEX `child_profile_family_idx` ON `child_profile` (`family_id`);--> statement-breakpoint
CREATE TABLE `consent_record` (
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
	CONSTRAINT "consent_record_purpose_check" CHECK("consent_record"."purpose" in ('vpc', 'ai_features', 'narration', 'gallery', 'co_authors', 'share_links', 'analytics')),
	CONSTRAINT "consent_record_action_check" CHECK("consent_record"."action" in ('granted', 'revoked')),
	CONSTRAINT "consent_record_method_check" CHECK("consent_record"."method" in ('card_check', 'id_check', 'knowledge_based', 'text_plus', 'consent_vendor'))
);
--> statement-breakpoint
CREATE INDEX `consent_record_lookup_idx` ON `consent_record` (`family_id`,`child_profile_id`,`purpose`,`recorded_at`);--> statement-breakpoint
CREATE TABLE `contributor` (
	`id` text PRIMARY KEY NOT NULL,
	`book_id` text NOT NULL,
	`parent_user_id` text,
	`child_profile_id` text,
	`role` text NOT NULL,
	`invited_by_parent_user_id` text,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`book_id`) REFERENCES `book`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`parent_user_id`) REFERENCES `parent_user`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`child_profile_id`) REFERENCES `child_profile`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`invited_by_parent_user_id`) REFERENCES `parent_user`(`id`) ON UPDATE no action ON DELETE set null,
	CONSTRAINT "contributor_role_check" CHECK("contributor"."role" in ('writer', 'illustrator', 'editor')),
	CONSTRAINT "contributor_exactly_one_person_check" CHECK(("contributor"."parent_user_id" is null) <> ("contributor"."child_profile_id" is null))
);
--> statement-breakpoint
CREATE INDEX `contributor_book_idx` ON `contributor` (`book_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `contributor_parent_role_unique` ON `contributor` (`book_id`,`parent_user_id`,`role`) WHERE "contributor"."parent_user_id" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX `contributor_child_role_unique` ON `contributor` (`book_id`,`child_profile_id`,`role`) WHERE "contributor"."child_profile_id" is not null;--> statement-breakpoint
CREATE TABLE `cover` (
	`id` text PRIMARY KEY NOT NULL,
	`book_id` text NOT NULL,
	`title` text DEFAULT '' NOT NULL,
	`back_blurb` text,
	`dedication` text,
	`front_image_asset_id` text,
	`author_image_asset_id` text,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`book_id`) REFERENCES `book`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`front_image_asset_id`) REFERENCES `asset`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`author_image_asset_id`) REFERENCES `asset`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE UNIQUE INDEX `cover_book_id_unique` ON `cover` (`book_id`);--> statement-breakpoint
CREATE TABLE `family` (
	`id` text PRIMARY KEY NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE `moderation_flag` (
	`id` text PRIMARY KEY NOT NULL,
	`family_id` text NOT NULL,
	`book_id` text,
	`page_id` text,
	`asset_id` text,
	`source` text NOT NULL,
	`category` text NOT NULL,
	`status` text DEFAULT 'open' NOT NULL,
	`resolved_by` text,
	`created_at` integer NOT NULL,
	`resolved_at` integer,
	FOREIGN KEY (`family_id`) REFERENCES `family`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`book_id`) REFERENCES `book`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`page_id`) REFERENCES `page`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`asset_id`) REFERENCES `asset`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "moderation_flag_source_check" CHECK("moderation_flag"."source" in ('text_filter', 'image_moderation', 'ai_output', 'user_report', 'staff')),
	CONSTRAINT "moderation_flag_category_check" CHECK("moderation_flag"."category" in ('personal_info', 'profanity', 'unsafe_image', 'fan_art', 'abuse_disclosure', 'other')),
	CONSTRAINT "moderation_flag_status_check" CHECK("moderation_flag"."status" in ('open', 'resolved', 'dismissed'))
);
--> statement-breakpoint
CREATE INDEX `moderation_flag_status_idx` ON `moderation_flag` (`status`,`created_at`);--> statement-breakpoint
CREATE INDEX `moderation_flag_family_idx` ON `moderation_flag` (`family_id`);--> statement-breakpoint
CREATE TABLE `orders` (
	`id` text PRIMARY KEY NOT NULL,
	`family_id` text NOT NULL,
	`placed_by_parent_user_id` text,
	`shipping_address_id` text,
	`status` text DEFAULT 'pending_payment' NOT NULL,
	`stripe_checkout_session_id` text,
	`currency` text DEFAULT 'usd' NOT NULL,
	`subtotal_cents` integer DEFAULT 0 NOT NULL,
	`tax_cents` integer DEFAULT 0 NOT NULL,
	`shipping_cents` integer DEFAULT 0 NOT NULL,
	`total_cents` integer DEFAULT 0 NOT NULL,
	`promised_ship_by` integer,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`family_id`) REFERENCES `family`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`placed_by_parent_user_id`) REFERENCES `parent_user`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`shipping_address_id`) REFERENCES `address`(`id`) ON UPDATE no action ON DELETE set null,
	CONSTRAINT "orders_status_check" CHECK("orders"."status" in ('pending_payment', 'paid', 'in_production', 'shipped', 'delivered', 'cancelled', 'refunded')),
	CONSTRAINT "orders_amounts_check" CHECK("orders"."subtotal_cents" >= 0 and "orders"."tax_cents" >= 0 and "orders"."shipping_cents" >= 0 and "orders"."total_cents" >= 0)
);
--> statement-breakpoint
CREATE UNIQUE INDEX `orders_stripe_checkout_session_id_unique` ON `orders` (`stripe_checkout_session_id`);--> statement-breakpoint
CREATE INDEX `orders_family_idx` ON `orders` (`family_id`);--> statement-breakpoint
CREATE TABLE `order_item` (
	`id` text PRIMARY KEY NOT NULL,
	`order_id` text NOT NULL,
	`book_id` text,
	`product` text NOT NULL,
	`quantity` integer DEFAULT 1 NOT NULL,
	`unit_price_cents` integer NOT NULL,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`order_id`) REFERENCES `orders`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`book_id`) REFERENCES `book`(`id`) ON UPDATE no action ON DELETE set null,
	CONSTRAINT "order_item_product_check" CHECK("order_item"."product" in ('softcover_8x8', 'hardcover_8_5x8_5')),
	CONSTRAINT "order_item_quantity_check" CHECK("order_item"."quantity" > 0),
	CONSTRAINT "order_item_unit_price_check" CHECK("order_item"."unit_price_cents" >= 0)
);
--> statement-breakpoint
CREATE INDEX `order_item_order_idx` ON `order_item` (`order_id`);--> statement-breakpoint
CREATE TABLE `page` (
	`id` text PRIMARY KEY NOT NULL,
	`book_id` text NOT NULL,
	`position` integer NOT NULL,
	`layout` text DEFAULT 'picture_top' NOT NULL,
	`text` text DEFAULT '' NOT NULL,
	`drawing_asset_id` text,
	`narration_asset_id` text,
	`writer_contributor_id` text,
	`illustrator_contributor_id` text,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`book_id`) REFERENCES `book`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`drawing_asset_id`) REFERENCES `asset`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`narration_asset_id`) REFERENCES `asset`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`writer_contributor_id`) REFERENCES `contributor`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`illustrator_contributor_id`) REFERENCES `contributor`(`id`) ON UPDATE no action ON DELETE set null,
	CONSTRAINT "page_layout_check" CHECK("page"."layout" in ('full_bleed', 'picture_top', 'text_only', 'spread')),
	CONSTRAINT "page_position_check" CHECK("page"."position" >= 0)
);
--> statement-breakpoint
CREATE UNIQUE INDEX `page_book_position_unique` ON `page` (`book_id`,`position`);--> statement-breakpoint
CREATE TABLE `parent_user` (
	`id` text PRIMARY KEY NOT NULL,
	`family_id` text NOT NULL,
	`role` text DEFAULT 'owner' NOT NULL,
	`name` text NOT NULL,
	`email` text NOT NULL,
	`email_verified` integer DEFAULT false NOT NULL,
	`grown_up_pin_hash` text,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`family_id`) REFERENCES `family`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "parent_user_role_check" CHECK("parent_user"."role" in ('owner', 'guardian'))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `parent_user_email_unique` ON `parent_user` (`email`);--> statement-breakpoint
CREATE INDEX `parent_user_family_idx` ON `parent_user` (`family_id`);--> statement-breakpoint
CREATE TABLE `print_job` (
	`id` text PRIMARY KEY NOT NULL,
	`order_item_id` text NOT NULL,
	`vendor` text NOT NULL,
	`vendor_id` text,
	`status` text DEFAULT 'queued' NOT NULL,
	`pdf_asset_id` text,
	`carrier` text,
	`tracking_number` text,
	`tracking_url` text,
	`shipped_at` integer,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`order_item_id`) REFERENCES `order_item`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`pdf_asset_id`) REFERENCES `asset`(`id`) ON UPDATE no action ON DELETE set null,
	CONSTRAINT "print_job_status_check" CHECK("print_job"."status" in ('queued', 'rendering', 'preflight_failed', 'submitted', 'in_production', 'shipped', 'delivered', 'failed', 'cancelled'))
);
--> statement-breakpoint
CREATE INDEX `print_job_order_item_idx` ON `print_job` (`order_item_id`);--> statement-breakpoint
CREATE INDEX `print_job_vendor_idx` ON `print_job` (`vendor`,`vendor_id`);--> statement-breakpoint
CREATE TABLE `story_plan` (
	`id` text PRIMARY KEY NOT NULL,
	`book_id` text NOT NULL,
	`structure` text NOT NULL,
	`answers` text DEFAULT '{}' NOT NULL,
	`page_count` integer,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`book_id`) REFERENCES `book`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "story_plan_page_count_check" CHECK("story_plan"."page_count" is null or "story_plan"."page_count" in (12, 16, 24))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `story_plan_book_id_unique` ON `story_plan` (`book_id`);--> statement-breakpoint
CREATE TABLE `theme` (
	`id` text PRIMARY KEY NOT NULL,
	`book_id` text NOT NULL,
	`font_key` text NOT NULL,
	`palette_key` text NOT NULL,
	`border_key` text,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`book_id`) REFERENCES `book`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `theme_book_id_unique` ON `theme` (`book_id`);--> statement-breakpoint
CREATE TABLE `version` (
	`id` text PRIMARY KEY NOT NULL,
	`book_id` text NOT NULL,
	`page_id` text,
	`snapshot_asset_id` text NOT NULL,
	`created_by_contributor_id` text,
	`label` text,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`book_id`) REFERENCES `book`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`page_id`) REFERENCES `page`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`snapshot_asset_id`) REFERENCES `asset`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`created_by_contributor_id`) REFERENCES `contributor`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE INDEX `version_book_idx` ON `version` (`book_id`,`created_at`);--> statement-breakpoint
CREATE INDEX `version_page_idx` ON `version` (`page_id`);