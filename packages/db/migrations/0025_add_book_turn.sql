CREATE TABLE `book_turn` (
	`book_id` text PRIMARY KEY NOT NULL,
	`family_id` text NOT NULL,
	`child_profile_id` text,
	`parent_user_id` text,
	`page_position` integer,
	`task` text NOT NULL,
	`passed_at` integer NOT NULL,
	FOREIGN KEY (`book_id`) REFERENCES `book`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`family_id`) REFERENCES `family`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`child_profile_id`) REFERENCES `child_profile`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`parent_user_id`) REFERENCES `parent_user`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "book_turn_task_check" CHECK("book_turn"."task" in ('write', 'draw', 'any')),
	CONSTRAINT "book_turn_one_person_check" CHECK(("book_turn"."child_profile_id" IS NULL) <> ("book_turn"."parent_user_id" IS NULL)),
	CONSTRAINT "book_turn_page_check" CHECK("book_turn"."page_position" IS NULL OR "book_turn"."page_position" >= 0)
);
--> statement-breakpoint
CREATE INDEX `book_turn_family_idx` ON `book_turn` (`family_id`);--> statement-breakpoint
CREATE INDEX `book_turn_child_idx` ON `book_turn` (`child_profile_id`);--> statement-breakpoint
CREATE INDEX `book_turn_parent_idx` ON `book_turn` (`parent_user_id`);