-- SS-106: story-text filters.
-- moderation_flag.field: the story-text field a text-filter flag is about
-- (page text, title, cover text, dedication, suggestion); null for other flags.
-- page.text_updated_at, book.title_updated_at and cover.*_updated_at: when
-- each field's text last changed (timestamps only, no content), so a
-- reviewer's decision on a flag holds only for the words it reviewed.
-- Hand-written ADD COLUMN with a column CHECK instead of drizzle-kit's table
-- rebuilds (as in 0003): D1 ignores PRAGMA foreign_keys=OFF, so rebuilding
-- book or page would cascade-delete rows that point at them, and the
-- generated moderation_flag copy selected the new column from the old table.
ALTER TABLE `moderation_flag` ADD `field` text CONSTRAINT "moderation_flag_field_check" CHECK("field" in ('page_text', 'book_title', 'cover_title', 'back_blurb', 'dedication', 'suggestion'));--> statement-breakpoint
ALTER TABLE `book` ADD `title_updated_at` integer;--> statement-breakpoint
ALTER TABLE `page` ADD `text_updated_at` integer;--> statement-breakpoint
ALTER TABLE `cover` ADD `title_updated_at` integer;--> statement-breakpoint
ALTER TABLE `cover` ADD `back_blurb_updated_at` integer;--> statement-breakpoint
ALTER TABLE `cover` ADD `dedication_updated_at` integer;
