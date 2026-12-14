-- SS-106: story-text filters. Adds the field a text-filter flag is about
-- (page text, title, cover text, dedication, suggestion). Hand-written
-- instead of drizzle-kit's table rebuild, whose copy selected the new column
-- from the old table: ADD COLUMN with a column CHECK gives the same
-- constraint without a rebuild (as in 0003). Nullable: AI-output and other
-- flags have no field.
ALTER TABLE `moderation_flag` ADD `field` text CONSTRAINT "moderation_flag_field_check" CHECK("field" in ('page_text', 'book_title', 'cover_title', 'back_blurb', 'dedication', 'suggestion'));
