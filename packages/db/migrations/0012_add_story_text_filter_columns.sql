-- SS-106: story-text filters.
-- moderation_flag.field: the story-text field a text-filter flag is about
-- (page text, title, cover text, dedication, suggestion); null for other flags.
-- book.title_updated_at: when the title last changed, so a reviewer's
-- decision on a title flag holds only for the title it reviewed.
-- Hand-written ADD COLUMN with a column CHECK instead of drizzle-kit's table
-- rebuilds (as in 0003): D1 ignores PRAGMA foreign_keys=OFF, so rebuilding
-- book would cascade-delete its pages, and the generated moderation_flag copy
-- selected the new column from the old table.
ALTER TABLE `moderation_flag` ADD `field` text CONSTRAINT "moderation_flag_field_check" CHECK("field" in ('page_text', 'book_title', 'cover_title', 'back_blurb', 'dedication', 'suggestion'));--> statement-breakpoint
ALTER TABLE `book` ADD `title_updated_at` integer;
