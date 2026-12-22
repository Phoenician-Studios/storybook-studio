CREATE TABLE `share_link` (
	`id` text PRIMARY KEY NOT NULL,
	`family_id` text NOT NULL,
	`book_id` text NOT NULL,
	`token_hash` text NOT NULL,
	`content_revision` integer NOT NULL,
	`created_at` integer NOT NULL,
	`expires_at` integer NOT NULL,
	`revoked_at` integer,
	FOREIGN KEY (`family_id`) REFERENCES `family`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`book_id`) REFERENCES `book`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `share_link_token_hash_unique` ON `share_link` (`token_hash`);--> statement-breakpoint
CREATE INDEX `share_link_book_idx` ON `share_link` (`book_id`);--> statement-breakpoint
CREATE INDEX `share_link_family_idx` ON `share_link` (`family_id`);--> statement-breakpoint
CREATE INDEX `share_link_expires_idx` ON `share_link` (`expires_at`);--> statement-breakpoint
-- SS-103: hand-written (drizzle-kit doesn't model triggers). Withdrawing the
-- family's `share_links` consent, or VPC, turns off every share link of the
-- family inside the statement that records the withdrawal, whichever code path
-- writes it (a toggle, a VPC withdrawal, closing the account, a future one).
-- Giving the consent again later doesn't bring a link back.
CREATE TRIGGER `share_link_revoke_on_consent` AFTER INSERT ON `consent_record`
WHEN NEW.`action` = 'revoked' AND NEW.`child_profile_id` IS NULL AND NEW.`purpose` IN ('vpc', 'share_links')
BEGIN
	UPDATE `share_link` SET `revoked_at` = NEW.`recorded_at` WHERE `family_id` = NEW.`family_id` AND `revoked_at` IS NULL;
END;
