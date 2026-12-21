-- SS-131: whether the printed book ends with the "Original art" spread, chosen
-- by the grown-up at approval. A plain ADD COLUMN (no table rebuild), off for
-- every existing book.
ALTER TABLE `book` ADD `original_art_spread` integer DEFAULT false NOT NULL;
