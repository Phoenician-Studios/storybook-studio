CREATE TABLE `book_pdf` (
	`id` text PRIMARY KEY NOT NULL,
	`family_id` text NOT NULL,
	`book_id` text NOT NULL,
	`content_revision` integer NOT NULL,
	`status` text DEFAULT 'queued' NOT NULL,
	`r2_key` text,
	`byte_size` integer,
	`created_at` integer NOT NULL,
	`expires_at` integer NOT NULL,
	FOREIGN KEY (`family_id`) REFERENCES `family`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`book_id`) REFERENCES `book`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "book_pdf_status_check" CHECK("book_pdf"."status" in ('queued', 'ready', 'failed')),
	CONSTRAINT "book_pdf_byte_size_check" CHECK("book_pdf"."byte_size" is null or "book_pdf"."byte_size" > 0),
	CONSTRAINT "book_pdf_ready_check" CHECK("book_pdf"."status" <> 'ready' or ("book_pdf"."r2_key" is not null and "book_pdf"."byte_size" is not null))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `book_pdf_r2_key_unique` ON `book_pdf` (`r2_key`);--> statement-breakpoint
CREATE INDEX `book_pdf_book_idx` ON `book_pdf` (`book_id`);--> statement-breakpoint
CREATE INDEX `book_pdf_family_idx` ON `book_pdf` (`family_id`);--> statement-breakpoint
CREATE INDEX `book_pdf_expires_idx` ON `book_pdf` (`expires_at`);--> statement-breakpoint
-- SS-104: hand-written (drizzle-kit doesn't model triggers). Whenever a
-- book_pdf row goes, however it goes (the hourly clean-up, or a cascade from
-- deleting the book, a child or the family), its R2 object's key is queued
-- in media_deletion under the request ID `book-pdf:<id>`, so the object is
-- deleted with it: straight away by the code that deleted the row
-- (`purgeQueuedMedia`), else by the nightly media purge.
CREATE TRIGGER `book_pdf_queue_media_on_delete` AFTER DELETE ON `book_pdf`
WHEN OLD.`r2_key` IS NOT NULL
BEGIN
	INSERT OR IGNORE INTO `media_deletion` (`r2_key`, `request_id`, `requested_at`, `family_id`)
	VALUES (OLD.`r2_key`, 'book-pdf:' || OLD.`id`, CAST((julianday('now') - 2440587.5) * 86400000 AS INTEGER), OLD.`family_id`);
END;
