# Retention schedule and automated deletion (SS-115)

COPPA ([16 CFR §312.10](https://www.ecfr.gov/current/title-16/chapter-I/subchapter-C/part-312/section-312.10)) requires a written retention policy, posted in the notice, and deletion once children's information is no longer reasonably necessary. Indefinite retention is never allowed (CLAUDE.md). This page explains how the published schedule and the jobs that enforce it fit together.

**INTERIM, pending attorney review. [ATTORNEY]** Nothing here is legal advice. The periods follow the Confluence page "Storybook Studio – Interim legal positions (pre-attorney)", section SS-115. A licensed attorney must confirm them before launch.

## One source

`packages/policy/src/retention.ts` is the single source:

- `retentionSchedule`: one row per kind of data, in plain language. The direct notice (`/consent`, SS-163) and the public privacy notice (`/privacy`) both render it, so what we post can't drift from what the jobs do. Changing a row changes the notice in substance: bump `directNotice.version` (`apps/web/lib/consent/notice.ts`). SS-115 added two rows (deletion requests, sign-in records): `direct-notice-2026-12-interim-4`. SS-86 added `ai_versions` (2026-12-14): `direct-notice-2026-12-interim-5`. SS-165 added `account_deletion` and enforces `consent_records` after an account closes: `direct-notice-2026-12-interim-7`. SS-121 added `live_editing` (the live editing copy of a book and at most 50 saved versions, deleted with the book): `direct-notice-2026-12-interim-10`. SS-90 added `suggestions` (grown-ups' suggestions on a page, deleted once taken or dismissed): `direct-notice-2026-12-interim-13`. SS-76 added `page_versions` (earlier versions of each page, 90 days, the 20 most recent per page): `direct-notice-2026-12-interim-14`. SS-75 added `characters` (the family's character library, kept until removed, deleted with the child whose drawing it is or with the account; saves that never finished uploading go after 24 hours): `direct-notice-2026-12-interim-15`. SS-74 added `paper_drawings` (the photo of a paper drawing without its location or camera details, and the tidied-up picture, kept as long as the book; the photo as it arrived is still deleted once processed): `direct-notice-2026-12-interim-16`.
- `accountDeletionKeeps` (SS-165): what deleting the whole account keeps, each with its period and why (consent records and the audit log 3 years, orders 7 years, anything a law requires). Shown on the dashboard's delete section and `/account-deleted`; `accountDeletionGraceDays` is 0.
- `retentionPeriods`: the numbers the jobs read. `packages/policy/test/retention.test.ts` checks that they match the wording.
- `minimumWarningDays` (30): no warned deletion happens unless its warning was recorded at least this long before (below).
- `parentRecordSchedule` (SS-180): parents' own records outside our database: today one row, `parent_email_contacts` (the parent's address and email records at Plunk, deleted 24 months after the last email or the night after the account is deleted). Parent-only, so not in the direct notice; it goes in the online notice when that covers parent records. Interim, pending attorney review.
- `notEnforcedByJob`: on a row no job enforces, the reason (no period of its own, a platform setting, data that doesn't exist yet). Not shown to parents.

`workers/jobs/test/retention.test.ts` (rows of all three schedules) fails if any row has neither an enforcing rule (`RetentionRule.enforces`, the backup job's `backupEnforces`, or the AI Gateway log job's `aiGatewayLogsEnforces`) nor a reason, if a rule names a row that doesn't exist, or if a row is both enforced and excused.

## The rules

The nightly retention sweep (08:17 UTC, from the jobs Worker's one hourly trigger `17 * * * *` (SS-177), the `retention` queue, `workers/jobs/src/handlers/retention.ts`) runs these as the retention system actor. Each goes through `@storybook-studio/db/access` and `authorize()`; the actions are retention-job only (`systemJobActions.retention`).

| Rule | Row(s) | What it deletes | Data access | Action |
|---|---|---|---|---|
| `account-deletions` | `account_deletion` | A parent's whole-account deletion left pending by a legal hold (the night the hold ends: this rule runs right after `legal-hold-expiry`) or by a failure part way (SS-165) | `resumeAccountDeletions` | `retention.deleteAccount` |
| `withdrawal-deletions`, `withdrawal-reminders` | `withdrawn_consent` | Child data 30 days after a consent withdrawal; day-1 and day-23 emails (SS-66) | `purgeWithdrawnChildData`, `sendWithdrawalReminders` | `childData.purgeWithdrawn`, `childData.remindWithdrawn` |
| `retention-warnings` | `untouched_drafts`, `books_and_account` | Records the warnings (below); deletes warnings made stale by an edit or a sign-in | `recordRetentionWarnings` | `retention.warnFamily` |
| `retention-warning-emails` | same | Sends the warnings in the outbox (fails safe without a mailer) | `sendRetentionWarningEmails` | `retention.warnFamily` |
| `untouched-drafts` | `untouched_drafts` | A draft with no edit for 12 months, warned at least 30 days before: the book, pages, files (R2 too), AI-use log | `purgeUntouchedDrafts` | `retention.purgeFamilyData` |
| `inactive-accounts` | `books_and_account` | No grown-up sign-in for 24 months, warned at least 30 days before: every child profile and book of the family, with their files. The parent account, consent records and audit log stay | `purgeInactiveAccounts` | `retention.purgeFamilyData` |
| `raw-uploads` | `raw_uploads` | Uploads past `delete_after` (processing sets it to 24 h after it finishes or fails), or never processed after 7 days | `purgeRawUploads` | `retention.purgeFamilyData` |
| `narration-off` | `narration` | Narration recordings of families whose `narration` consent is off (within the posted 7 days; deleted with the book by cascade otherwise) | `purgeNarrationOff` | `retention.purgeNarration` (refused while narration is on) |
| `print-files` | `print_files` | Print PDFs (interior and cover, SS-97): 60 days after delivery (`printFileAfterDeliveryDays`), 90 days after shipping when no delivery is recorded (`printFileAfterShipDays`), 30 days after the job is cancelled or fails (`printFileAfterCancelDays`), and a print file no job points at (a replaced or abandoned render) after a day. The file and its R2 object. Interim, pending attorney review (Confluence 6750209, SS-115 schedule) | `purgeExpiredPrintFiles` | `retention.purgeFamilyData` |
| `moderation-flags` | `moderation_flags` | Flags resolved or dismissed over 12 months ago; backstop: flags never resolved, 24 months after they were raised (interim, pending attorney review). A book whose unresolved flag the backstop deletes gets a `needs_review` hold in the same batch, so it stays held until a reviewer clears it (SS-110, [staff-review.md](staff-review.md)) | `purgeResolvedModerationFlags` | `retention.purgeFamilyData` |
| `suggestions` | `suggestions` | Suggestions taken or dismissed while their family was on legal hold (SS-90), once the hold ends. Taking or dismissing one otherwise deletes it at once; open ones go with their page, book, family or author | `purgeDecidedSuggestions` | `retention.purgeFamilyData` |
| `sign-in-records` | `sign_in_records` | Expired parent sessions (and their kid-mode sessions and grown-up unlocks), expired verification tokens, child and grown-up PIN attempts older than their 15-minute windows (SS-64, SS-65) | `purgeExpiredSessions` | `retention.purgeSessions` |
| `staff-auth-records` | `staff_accounts`, `staff_sessions`, `staff_sign_in_audit` (the internal staff schedule, `staffRetentionSchedule`, not shown to parents) | Expired staff sessions, second-factor challenges and enrollment links; staff accounts disabled, or never enrolled, for 30 days; staff sign-in audit events older than 1 year (SS-171, [staff-auth.md](staff-auth.md#retention-and-deletion)) | `purgeStaffAuthRecords` | `retention.purgeStaffAuth` |
| `page-versions` | `page_versions` | Saved versions of a page (SS-76) 90 days after each was saved (`pageVersionDays`), and all but each page's 20 most recent (`pageVersionsPerPage`), with the earlier drawings no page, kept version, cover or AI version uses (file and R2 object). Runs before `ai-versions`. Skips legal holds. See [version-history.md](version-history.md) | `purgePageVersions` | `retention.purgeFamilyData` |
| `ai-versions` | `ai_versions` | AI versions of a page's picture (SS-86) not in the book for 30 days (`aiVersionUnchosenDays`, counted from when each was made or last taken out of the book), and at once any whose page is gone, or the original drawing a Magic Polish version was made from. Page pictures (SS-237) follow the same rule, but may have no drawing behind them. The AI file and its R2 object; the version row goes with its file. Never the child's original. Also the Magic Polish and page picture requests (SS-83, SS-237, `magic_polish_request`: IDs, a style and a status) 30 days after they finished, or a day after they were asked for if they never finished | `purgeIdleAiVersions` | `retention.purgeFamilyData` |
| `ai-quota-windows` | `ai_rate_limits` | Ended AI rate-limit windows (SS-34) | `purgeExpiredAiQuota` | `aiQuota.purgeExpired` |
| `closed-accounts` | `consent_records`, `account_deletion` | What a deleted account kept (`accountDeletionKeeps`): consent records and the audit log 3 years after closing (`closedAccountRecordDays`), orders 7 years after each order (`orderRecordDays`), then the empty family row (SS-165) | `purgeClosedAccounts` | `retention.purgeClosedAccount` |
| `book-rooms` | `live_editing` | The live editing room (SS-121, a Durable Object, [live-editing.md](live-editing.md)) of every book or page deleted since the last sweep, whatever deleted it: D1 triggers queue each deleted `book` and `page` row in `book_room_deletion` (migration 0021). A deleted book's room is wiped (document, snapshots, sockets); a deleted page leaves the document and every snapshot. Skips legal holds | `purgeDeletedBookRooms` (`@storybook-studio/db/access/book-room`) | `bookRoom.purge` |
| `book-pdfs` | `book_pdfs` | Parents' PDFs of approved books (SS-104) that expired (23 hours after they were made), failed, or are out of date (the book changed or isn't approved any more), object and row. Runs **every hour** with `data-exports` (`handlers/data-export-cron.ts`) as well as in the sweep. Skips legal holds. See [book-pdf.md](book-pdf.md) | `purgeBookPdfs` | `retention.purgeBookPdfs` |
| `share-links` | `share_links` | The records of family share links (SS-103), with their view logs (SS-105, cascade), that can't work any more: past their 7 days, turned off, or of an older version of the book. Runs **every hour** with `data-exports`, and in the sweep. Skips legal holds. The link itself stops at once, without waiting for this ([share-links.md](share-links.md)) |
| `data-exports` | `data_exports` | Parents' download ZIPs (SS-166) that were downloaded or have expired, object and row (normally the download deletes its own at once). A ZIP expires 23 hours after it was made, and the same rule also runs **every hour** (the hourly trigger `17 * * * *`, `handlers/data-export-cron.ts`), so none outlives the posted 24 hours. Skips legal holds | `purgeDataExports` | `retention.purgeDataExports` |
| `email-contacts` | `parent_email_contacts` (the parent record schedule, `parentRecordSchedule`, not in the direct notice) | Parents' contacts at Plunk, with the email and event records Plunk keeps on them (SS-180): the night after an account deletion marked them, once no parent account has the address, or after 24 months with no email to it (`emailContactIdleDays`; interim, pending attorney review, owner decision 2026-12-15). Through Plunk's API, then the `email_contact` row. A failed call keeps the row and fails the rule (retry, alert). Skips legal holds. See [email.md](email.md#retention-at-plunk-ss-180) | `deleteEmailContacts` | `retention.deleteEmailContacts` |
| `waitlist` | `waitlist` (the waitlist schedule, `waitlistRetentionSchedule`, shown on `/privacy#waitlist`, not in the direct notice) | Waitlist addresses (SS-45): never confirmed after 7 days, confirmed 24 months ago; and confirmation links past their 24 hours are cleared. Parents' addresses only, counts only in the log. See [waitlist.md](waitlist.md) | `purgeWaitlist` | `retention.purgeWaitlist` |
| `deleted-media` | `deletion_requests` | R2 objects a deletion couldn't delete at once (SS-66) | `purgeDeletedMedia` | `media.purge` |
| `deletion-window` | `deletion_requests` | Deletes nothing: alerts (`retention.deletion.overdue`, error) on any file queued past the 7-day target | `checkDeletionWindow` | `media.purge` |
| backup (09:17 UTC, hourly trigger) | `backups` | Exports older than 30 days (SS-35, [backups.md](backups.md)) | `runBackup` | `database.backup` |
| `ai-gateway-logs` (10:17 UTC, hourly trigger) | `ai_request_logs` | The environment's AI Gateway log entries created more than 30 days (`aiGatewayLogDays`) before the run (SS-168): one `DELETE …/ai-gateway/gateways/{id}/logs` with a `created_at lt <cutoff>` filter (`workers/jobs/src/handlers/ai-gateway-logs-cron.ts`). Entries hold request details only (payload logging is off); the job never reads one. The gateway's 10,000-entry cap stays as a backstop. Interim, pending attorney review | none: Cloudflare's API, not D1 (`authz-exempt.json`) | none (no family data) |

Rows with no rule, and why: `child_profile` (no period; deleted by the parent), `ai_use_log` (cascades with the book, page, child and family), `voice_typing` (never stored, SS-72: [voice-typing.md](voice-typing.md)), `service_logs` (Workers Logs' platform retention). The reasons are in `retention.ts`.

### Safe, idempotent batches

- Each deletion is one D1 batch per book or family. Every statement re-checks its condition in SQL when the batch runs (still due, still warned long enough, not on legal hold), so an edit or a sign-in at the last moment wins and a repeated run deletes nothing more.
- R2 objects are queued in `media_deletion` in the same batch, deleted straight after, and left for `deleted-media` if R2 fails.
- Each rule works through at most 200 families or books a night (`nightlyLimit`); the rest wait for the next night. The sign-in sweep deletes in chunks of 500.
- `family.legal_hold` pauses every rule for that family; held items are counted (`retention.rule.held`, warn) and checked again each night. The first rule, `legal-hold-expiry` (SS-167), ends holds past their expiry, so what they paused is deleted in the same sweep, and deletes hold records 3 years after the hold ended. It enforces the `safety_holds` row. See [legal-hold.md](legal-hold.md).
- Audit rows (IDs and counts only): `book.deleted_untouched`, `child_data.deleted_inactive` plus one `child_profile.deleted` (reason `account_inactive`) per child, `retention.warning_sent`.

## Warnings before deletion

`retention_warning` (`packages/db/src/schema/retention.ts`) is the durable outbox and what the parent dashboard shows. IDs and times only: family, book (for a draft), kind, stage, `recorded_at`, `deletes_after`, `emailed_at`.

- Drafts: one warning at 11 months without an edit (`draft_11_months`).
- Inactive accounts: at 60 and 30 days before the 24 months (`account_60_days`, `account_30_days`). Only families that still hold child data or books.
- **No deletion without a warning recorded at least `minimumWarningDays` (30) before, and after the last edit or sign-in.** A warning recorded late (the job was down) pushes the deletion back; it never deletes without notice. `deletes_after` is the later of the scheduled date and 30 days after the warning.
- An edit, "Keep this draft", or a grown-up sign-in makes a warning stale; the next sweep deletes it and the clock starts again.

**Why 30 days (interim, pending attorney review).** COPPA requires deletion once data isn't needed and doesn't require notice before it; the notice is ours. 30 days matches what we post (a warning at 11 months before the 12-month draft deletion; the last account warning 30 days before), the 30-day withdrawal grace period (SS-112), and published practice (Khan Academy gives about 90 days before an inactivity deletion; Clever handles deletion requests within 30). A longer floor would keep children's data longer than posted; a shorter one would give parents less time than we promise.

**Channels.** Email goes through Plunk (SS-170, [email.md](email.md)), turned on per environment by the `PLUNK_SECRET_KEY` and `EMAIL_FROM` Worker secrets. Staging has them; dev and production don't yet. So:

- The jobs send through a `Mailer` (`workers/jobs/src/email.ts`, the same shape as the web app's `EmailSender`). `mailerFor(env)` returns the Plunk mailer where both secrets are set, and none elsewhere. Without it, `retention-warning-emails` sends nothing, leaves the warnings in the outbox and logs `retention.warning_email.skipped` (warn, `reason: "email_not_configured"`). That warning is expected only while email is off in that environment; once the secrets are set it stops, and the outbox drains on the next sweep. A failed send leaves the warning in the outbox, fails the rule (retry, alert) and goes again the next night. Half-set secrets fail the rule too.
- The **family page** (`/family`) lists drafts due for deletion with their date and a **Keep this draft** button (`listRetentionNotices`, `keepDraft`). It's not behind the grown-up PIN: keeping a draft deletes nothing.
- An inactive-account warning can't be shown in the app (signing in cancels it), so until email is on in an environment the 60- and 30-day warnings are recorded but reach no one there. **The Plunk secrets must be set in production before launch** ([email.md](email.md#turning-email-on-owner)), or this copy changes.

`parent_user.last_signed_in_at` (written by the auth module when a session starts) is what "grown-up sign-in" means. For accounts from before the column, the rule counts from the newest session or the account's creation.

## Deletion requests from the privacy dashboard

A parent's deletion (`deleteChildProfile`, SS-66) removes the rows at once and the R2 objects straight after. Objects R2 refuses wait in `media_deletion` for the nightly `deleted-media` rule. The posted window is "within 7 days, and always within 30". Deleting one book (`deleteBook`, SS-230, `/books/<id>/delete`, behind the grown-up PIN) works the same way, for a draft or a finished book; its audit row is `book.deleted`. A paid copy that hasn't shipped keeps the book until it has. `deletion-window` alerts every night on anything queued past 7 days that isn't on legal hold, so the 30-day limit is never reached silently.

## Monitoring

- Logs: `retention.rule.completed` (count) and `retention.rule.failed` (error, alert) per rule, `retention.sweep.completed`. A failing rule fails the sweep, which retries and, after its last retry, dead-letters (`job.dead_lettered`, alert). See [background-jobs.md](background-jobs.md#alerts).
- The AI Gateway log job (SS-168) logs `retention.ai_gateway_logs.completed` or `retention.ai_gateway_logs.failed` (error, alert: a missing `AI_GATEWAY_LOGS_TOKEN`, account or gateway ID, or the API refusing), and writes its own `ai-gateway-logs` data point (the API returns no count, so `deleted` is 0; watch the outcome). It isn't queued: a failed night alerts and the next night tries again.
- Workers Analytics Engine: one data point per rule per night in `storybook_studio_<env>_retention_metrics` (binding `RETENTION_METRICS`): the rule name, outcome and counts (deleted, warned, held, pending). No IDs, titles or content (`packages/observability/src/jobMetrics.ts`). A rule whose count goes flat, or a failed outcome, is worth a look. Example query:

  ```sql
  SELECT blob3 AS rule, blob4 AS outcome, SUM(double1) AS deleted, SUM(double3) AS held, SUM(double4) AS pending
  FROM storybook_studio_production_retention_metrics
  WHERE timestamp > NOW() - INTERVAL '7' DAY
  GROUP BY rule, outcome
  ```

## Backups

Deleted data can stay in the nightly D1 export and in D1 Time Travel for up to 30 days, then rolls off. See [backups.md](backups.md#how-deleted-data-ages-out-of-backups).

## Open items

- **[ATTORNEY]** Every period, the 30-day warning floor, and the inactivity deletion keeping the parent account.
- AI Gateway logs (SS-168): the job fails and alerts every night until the `AI_GATEWAY_LOGS_TOKEN` secret is set in each environment (an API token with **Account → AI Gateway → Edit** only, on this account). See [ai-gateway.md](ai-gateway.md#logs-interim-pending-attorney-review).
- Email: the Plunk adapter is in (SS-170); staging has its secrets, and in dev and production the outbox waits for theirs ([email.md](email.md#turning-email-on-owner)). Plunk keeps parents' contacts and email records until we delete them: SS-180's `email-contacts` rule deletes them (24 months after the last email, or after the account is deleted). **[ATTORNEY]** the Plunk terms check and the 24-month period; Plunk to confirm in writing that deleting a contact deletes its email records (our reading of its source).
- Download ZIPs (SS-166) and book PDFs (SS-104): add an R2 lifecycle rule on `export/` (1 day) in dev, staging and production as a backstop to the `data-exports` rule.
- Print files (SS-97, 2026-12-14): the `print-files` rule enforces our copy. **[ATTORNEY]** the 60/90/30-day periods. The print vendor's copy (at most 30 days after shipping) is a contract term for SS-99. Print files also go with the book, with the child's profile (every book the child worked on) and with the account. `delivered_at` is set by the vendor integration (SS-99); until then the 90-day shipping backstop applies.
- Orders of open accounts: `orderRecordDays` (7 years) is enforced only for closed accounts (`closed-accounts`); the rule for open accounts comes with checkout, which creates the first orders. **[ATTORNEY]** the 7-year period is unverified.
