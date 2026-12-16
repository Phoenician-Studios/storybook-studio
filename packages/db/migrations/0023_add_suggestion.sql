CREATE TABLE `suggestion` (
	`id` text PRIMARY KEY NOT NULL,
	`family_id` text NOT NULL,
	`book_id` text NOT NULL,
	`page_id` text NOT NULL,
	`author_parent_user_id` text NOT NULL,
	`kind` text NOT NULL,
	`sticker` text,
	`text` text NOT NULL,
	`decided_at` integer,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`family_id`) REFERENCES `family`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`book_id`) REFERENCES `book`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`page_id`) REFERENCES `page`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`author_parent_user_id`) REFERENCES `parent_user`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "suggestion_kind_check" CHECK("suggestion"."kind" in ('words', 'note')),
	CONSTRAINT "suggestion_sticker_check" CHECK("suggestion"."sticker" in ('star', 'heart', 'lightbulb', 'question', 'thumbs_up')),
	CONSTRAINT "suggestion_sticker_on_note_check" CHECK("suggestion"."kind" = 'note' OR "suggestion"."sticker" IS NULL)
);
--> statement-breakpoint
CREATE INDEX `suggestion_page_idx` ON `suggestion` (`page_id`);--> statement-breakpoint
CREATE INDEX `suggestion_book_idx` ON `suggestion` (`book_id`);--> statement-breakpoint
CREATE INDEX `suggestion_author_idx` ON `suggestion` (`author_parent_user_id`);--> statement-breakpoint
CREATE INDEX `suggestion_decided_idx` ON `suggestion` (`decided_at`);