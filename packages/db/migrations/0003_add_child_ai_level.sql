-- SS-63: the parent's AI level per child (off / light / full), off by default.
-- Hand-written instead of drizzle-kit's table rebuild: D1 ignores
-- PRAGMA foreign_keys=OFF, so dropping child_profile would cascade-delete
-- every contributor, asset and consent row that points at a child. ADD COLUMN
-- with a column CHECK gives the same constraint without a rebuild.
ALTER TABLE `child_profile` ADD `ai_level` text DEFAULT 'off' NOT NULL CONSTRAINT "child_profile_ai_level_check" CHECK("ai_level" in ('off', 'light', 'full'));
