-- SS-173 (0018; 0017 is SS-165's account deletion): a parent may keep a personal-information flag for a private print.
-- moderation_flag.kept_for_print_by / kept_for_print_at: the parent user and
-- when (IDs and times only, no text). kept_for_print_revision: the field's
-- text revision the parent kept; the keep counts only while the field is
-- still at it. The flag stays open, so share links, the gallery and the
-- staff queue still see it. Plain ADD COLUMN, no table rebuild.
ALTER TABLE `moderation_flag` ADD `kept_for_print_by` text;--> statement-breakpoint
ALTER TABLE `moderation_flag` ADD `kept_for_print_at` integer;--> statement-breakpoint
ALTER TABLE `moderation_flag` ADD `kept_for_print_revision` integer;