-- SS-107: image moderation state on each asset. Hand-written instead of
-- drizzle-kit's table rebuild: D1 ignores PRAGMA foreign_keys=OFF, so
-- dropping `asset` would cascade (pages, covers, AI versions, characters).
-- ADD COLUMN with a column CHECK gives the same constraint without a rebuild.
-- Every existing asset starts `unchecked` (shown while it waits, as today).
ALTER TABLE `asset` ADD `moderation_status` text DEFAULT 'unchecked' NOT NULL CONSTRAINT "asset_moderation_status_check" CHECK("moderation_status" in ('unchecked', 'held', 'passed', 'blocked'));--> statement-breakpoint
ALTER TABLE `asset` ADD `moderated_at` integer;
