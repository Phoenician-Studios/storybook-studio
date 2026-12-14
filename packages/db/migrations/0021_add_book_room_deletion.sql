CREATE TABLE `book_room_deletion` (
	`id` text PRIMARY KEY NOT NULL,
	`book_id` text NOT NULL,
	`page_id` text,
	`family_id` text,
	`queued_at` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `book_room_deletion_book_idx` ON `book_room_deletion` (`book_id`);--> statement-breakpoint
CREATE INDEX `book_room_deletion_queued_idx` ON `book_room_deletion` (`queued_at`);
--> statement-breakpoint
-- SS-121: hand-written (drizzle-kit doesn't model triggers). Every deleted
-- book or page queues its live editing room for the nightly wipe, inside the
-- deleting statement's own transaction, whichever code path deletes it. A
-- page deleted along with its book (the cascade) adds nothing: the book's
-- row wipes the whole room. IDs and times only.
CREATE TRIGGER `book_room_deletion_on_book_delete` AFTER DELETE ON `book`
BEGIN
	INSERT INTO `book_room_deletion` (`id`, `book_id`, `page_id`, `family_id`, `queued_at`)
	VALUES (lower(hex(randomblob(16))), OLD.`id`, NULL, OLD.`family_id`, CAST(strftime('%s', 'now') AS INTEGER) * 1000);
END;
--> statement-breakpoint
CREATE TRIGGER `book_room_deletion_on_page_delete` AFTER DELETE ON `page`
WHEN EXISTS (SELECT 1 FROM `book` WHERE `id` = OLD.`book_id`)
BEGIN
	INSERT INTO `book_room_deletion` (`id`, `book_id`, `page_id`, `family_id`, `queued_at`)
	VALUES (lower(hex(randomblob(16))), OLD.`book_id`, OLD.`id`, (SELECT `family_id` FROM `book` WHERE `id` = OLD.`book_id`), CAST(strftime('%s', 'now') AS INTEGER) * 1000);
END;
