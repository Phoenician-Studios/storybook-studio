-- SS-110: the staff review queue (0016; 0014 is SS-167's legal hold, 0015 SS-171's staff auth).
-- book.review_hold / review_hold_at: a review hold apart from open flags
-- (`needs_review`, set by the retention backstop when it deletes a flag
-- nobody resolved; `blocked`, set by a reviewer). The release gate refuses
-- while it is set; only a reviewer clears it. No content.
-- book.review_hold_by / review_hold_two_reviewers: who set the hold and whether
-- whether two reviewers are needed to lift it (a child-safety or escalated
-- flag is behind it), for the second-reviewer rule (SS-109).
-- moderation_flag.decision / escalated_by / escalated_at / decided_at: the
-- reviewer's latest decision and who escalated it. IDs and times only.
-- Hand-written ADD COLUMN with a column CHECK instead of drizzle-kit's table
-- rebuilds (as in 0003 and 0013): D1 ignores PRAGMA foreign_keys=OFF, so
-- rebuilding book would cascade-delete every row that points at it.
ALTER TABLE `book` ADD `review_hold` text CONSTRAINT "book_review_hold_check" CHECK("review_hold" in ('needs_review', 'blocked'));--> statement-breakpoint
ALTER TABLE `book` ADD `review_hold_at` integer;--> statement-breakpoint
ALTER TABLE `book` ADD `review_hold_by` text;--> statement-breakpoint
ALTER TABLE `book` ADD `review_hold_two_reviewers` integer DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE `moderation_flag` ADD `decision` text CONSTRAINT "moderation_flag_decision_check" CHECK("decision" in ('approved', 'blocked', 'change_requested', 'escalated'));--> statement-breakpoint
ALTER TABLE `moderation_flag` ADD `escalated_by` text;--> statement-breakpoint
ALTER TABLE `moderation_flag` ADD `escalated_at` integer;--> statement-breakpoint
ALTER TABLE `moderation_flag` ADD `decided_at` integer;
