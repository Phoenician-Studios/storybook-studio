# Parent privacy dashboard (SS-66)

COPPA §312.6 gives a parent the right to review the information held about their child, to have it deleted, and to refuse its further use. The dashboard at `/settings/privacy` ("Your data" on the Settings mockup board) is where they do that. It is linked from `/family` as "Your children’s data".

## What it shows

One card per child, from `getChildDataOverview` (`packages/db/src/access/childData.ts`):

| Section | What | Source |
|---|---|---|
| Profile | Nickname, age band, that the avatar is a preset picture, that the PIN is stored only as a hash, the AI level | `child_profile` (never `pin_hash`) |
| Books | Each book the child contributes to: title, status, last change, how many pages they're credited on | `book`, `contributor`, `page` |
| Drawings and files | Each file the child made: kind, date, whether the upload finished | `asset` (`created_by_child_profile_id`) |
| Share links | Each private share link to a book the child works on (SS-103): which book, when it was made, when it runs out or that it was turned off. Never the link. In the download too, with when each was opened (SS-105) | `share_link`, `share_link_view` |
| AI help log | Each AI call the child made, and each AI call on a page credited to them (by a grown-up or another child too): which helper, who (this child, another child or a grown-up; another child is never named), which model, when. Never the content. In the download too | `ai_use_log` (SS-82), newest first |

A section a later ticket fills in is a `PlannedSection` (`built`, `entries`): set `built: true` and load the entries in `childView`. New kinds of child data (narration, gallery requests) get their own section the same way, so the dashboard keeps showing everything held.

Above the toggles, while the `family-share-links` flag is on, "Private share links that are on" lists the whole family's working links with how often and when each was opened, and "Turn off" (SS-105, `family.listShareLinks`; not in a staff view). See [share-links.md](share-links.md#who-opened-it-when-the-view-log-ss-105).

Looking needs no grown-up PIN (`childData.review`, parent of the family only), and stays open after consent is withdrawn.

## Deleting a child

Saved characters (SS-75) go with the child too: those the child saved and those a grown-up saved from the child's drawing ([character-library.md](character-library.md)). They are listed among the child's files and their pictures are in the ZIP.

"Delete Pip’s profile" (with a confirmation box) calls `deleteChildProfileAction` → `deleteChildProfile`. It needs the grown-up PIN (`childProfile.delete`, SS-65 gate) and works without VPC, so a parent can always delete.

| Goes | Stays |
|---|---|
| The profile, its contributor rows, consents, sign-in attempts and kid-mode sign-ins (cascade) | The parent account, other children, consent records and the audit log (retention schedule: consent records are kept) |
| Every page the child is credited on (writer or illustrator) | Books shared with others, without the child's pages; their credits regenerate from the remaining pages |
| Books only this child worked on, with everything in them | Orders (parent data); `order_item.book_id` becomes null |
| Every file the child made, and the files on the deleted pages and books, **including the R2 objects** | |
| The AI-use log of the deleted pages and books, and of the child's own AI calls (cascade, SS-82) | The AI-use log of other pages, for example the parent's own |

One D1 batch writes the `child_profile.deleted` audit row (IDs and counts only: pages, books, files), queues the R2 keys in `media_deletion`, and deletes the rows. Each statement selects its rows in SQL when the batch runs, so a page added between the check and the batch goes too. The request then deletes the R2 objects. If R2 fails, the rows are still gone and the keys stay queued: the nightly retention sweep deletes them (`deleted-media` rule, below). The action logs counts only (`privacy.child_deleted`, a warning when files are pending).

## Deleting the whole account (SS-165)

"Delete the whole account" (the danger zone at the end of the dashboard, "Delete… the whole account" on the Settings board) calls `deleteAccountAction` → `deleteFamilyAccount` (`packages/db/src/access/accountDeletion.ts`). It needs, in this order:

1. A verified parent session not in kid mode (the family comes from the session, never the form).
2. `family.delete`: own family, with the **grown-up PIN** unlocked on this session (SS-65). Open without VPC, so a parent who withdrew consent can still delete.
3. The **account password**, checked by Better Auth and rate-limited with the PIN module's password attempts (5 in 15 minutes, then a lockout and a `grown_up_pin.locked_out` audit row).
4. A ticked confirmation. The section lists what we keep (`accountDeletionKeeps`) and offers the download above it.

**No grace period** (`accountDeletionGraceDays = 0`; interim, pending attorney review **[ATTORNEY]**). COPPA §312.6(a)(2) lets the parent direct us to delete their child's information, and §312.10 allows keeping it only while it serves its purpose; once the parent closes the account none is left. A cancel window would keep children's data after the parent asked us to delete it, and the request is already hard to make by mistake (PIN, password, confirmation). This differs on purpose from the 30 days after a *withdrawal*, where the parent hasn't asked for deletion yet and may come back.

| Goes, at once | Kept (`accountDeletionKeeps` in `packages/policy/src/retention.ts`) |
|---|---|
| Every child, through the same statements as a child's own deletion (`childDeletionStatements`, reason `account_deleted`): profile, pages, books, files, consents, sign-in attempts, kid-mode sign-ins | Consent records (the parent's ID on them nulled): 3 years after closing (`closedAccountRecordDays`) |
| Every other book and file of the family, with what cascades from them (pages, story plans, covers, versions, AI-use log, AI versions, flags, warnings), **R2 objects included** | The audit log (IDs and counts only), the `account.deleted` row included: 3 years after closing |
| Moderation flags, retention warnings, withdrawal schedules, AI rate-limit windows, kid-mode and grown-up unlocks, addresses | Orders (amounts, tax, status, dates; the placing parent and the address nulled): 7 years after each order (`orderRecordDays`) |
| The parents' verification tokens, the parent accounts and, by cascade, their sessions (so the browser is signed out), credentials and PIN attempts; their co-author rows on other families' books (those pages stay, without a credit) | Legal holds and their events (their own 3-year rule, [legal-hold.md](legal-hold.md)); the media deletion queue until it's empty |

The family row itself stays, with no personal information on it, as the anchor for what is kept. The nightly `closed-accounts` rule deletes the kept records when their periods run out, then the family row (and its `account_deletion` row by cascade).

**Consent ends with the account.** The deletion batch also writes a `revoked` consent row (and a `consent.revoked` audit row, reason `account_deleted`) for every family-wide purpose still granted, so the kept consent records end with the closing, and any write still in flight that re-checks VPC in SQL (a child profile being created at that moment) writes nothing. A child profile created between the request's snapshot of the children and the batch is deleted by the same batch.

**Order and safety.** The request is recorded first, on its own (`account_deletion`, `pending`, plus an `account.deletion_requested` audit row). One D1 batch then writes the `account.deleted` audit row (counts: children, books, files, parents), deletes every row above and queues every R2 key in `media_deletion` **in the same batch**, so no file can be orphaned; every statement re-checks, when the batch runs, that the request is still pending and the family isn't on legal hold, and the request is marked `completed` last. The request then deletes the R2 objects; any R2 refuses stay queued for the nightly `deleted-media` rule. If the batch fails, the request stays pending and the nightly `account-deletions` rule (`resumeAccountDeletions`, `retention.deleteAccount`) finishes it. Running it again deletes nothing more. The action logs counts only (`privacy.account_deleted`; a warning when files are pending), never the password.

**Legal hold.** On hold, nothing is deleted: the parent sees only the generic "We can’t delete this right now. Please contact us and we’ll help." (`?accountError=held`), the request stays recorded as pending, and the `account-deletions` rule, which runs straight after `legal-hold-expiry`, deletes the account the night the hold ends (logging `retention.account_deletion.held`, a count, while it waits). The kept-records list on the dashboard never says "hold" or "report", so it can't tip anyone off. **[ATTORNEY]**: as for a child's deletion, whether a hold should block a parent's request outright.

After the deletion the parent lands on `/account-deleted` (public and static): what was deleted, the storage and backup windows, and what we keep. No "done" email yet: the email adapter exists (Plunk, SS-170) but the account deletion doesn't send one, and the parent's address is deleted with the account (at Plunk too, the next night: SS-180, [email.md](email.md#retention-at-plunk-ss-180)). **[ATTORNEY]**: the interim schedule says the parent gets an email when a deletion request is done; sending it would mean keeping the address until the files are gone.

**The waitlist (SS-45).** If a parent's address is also on the landing page's waitlist, that entry is deleted in the same batch as the account, under the same guard (so not while a legal hold makes the deletion wait). See [waitlist.md](waitlist.md).

## Downloading everything

"Download your children’s data" (`/settings/privacy/export`, a route handler) returns a JSON file from `exportChildData`: each child's profile (never the PIN hash), their books with the words of the pages they're credited on and each book's story plan (SS-67), the list of their files and the AI-use log. Drawings themselves aren't in the file; it lists them by kind and date. It needs the grown-up PIN (`childData.export`) and works without VPC, so it works during the 30 days after a withdrawal. Each download writes a `child_data.exported` audit row (counts only). The response is never cached.

### With the drawings and recordings: the ZIP (SS-166)

"Download everything (books, drawings, recordings)" is a plain form post to `/settings/privacy/export/archive` (same origin only; not a server action, so the browser saves the file itself). `createChildDataArchive` (`packages/db/src/access/dataExport/`):

1. Authorizes `childData.export` (own family, grown-up PIN, open without VPC like the JSON), refuses after 10 ZIPs in 24 hours (`ArchiveRateLimitedError`), and builds the JSON export.
2. Picks each child's **drawings and narration recordings**: the ready `drawing` and `narration` files they made, or that sit on pages credited to them. Not included: raw photo uploads (deleted after processing), cover and author pictures, AI versions (the original drawing always is), files of other families.
3. Checks the limits before writing anything: at most 300 files and 250 MiB (`ArchiveTooLargeError`; the dashboard points to the JSON and to us). The limits keep one request within a Worker's memory, CPU and subrequest budget.
4. Replaces the family's previous ZIP, writes the `data_export` row, then streams the ZIP into R2 under `export/<uuid>`: entries are stored (drawings and recordings are compressed already), one R2 object read at a time, never the whole archive in memory. The ZIP's exact length is computed from the sizes in D1 first, so R2 takes the stream through a `FixedLengthStream`; an object that's missing or a different size fails the ZIP and nothing is kept.
5. Writes a `child_data.archived` audit row (counts and bytes only) and returns a signed URL (`op: "export"`, 5 minutes) to `/settings/privacy/export/archive/<token>`.

Inside the ZIP: `README.txt`, `children.json` (the JSON export plus `archive.files`: which file is which child's, on which book and page) and `<n>-<nickname>/drawings/…`, `<n>-<nickname>/recordings/…`.

The download (`readDataExport`) needs the token **and** the family's signed-in parent with the grown-up PIN, so a leaked link is useless on its own; another family gets the same 404. Once every byte has been sent, the ZIP's row and object are deleted (`finishDataExport`). A download cut short keeps it for another try. Whatever is left, a ZIP downloaded or expired (23 hours after it was made), the `data-exports` rule deletes: it runs every hour as well as in the nightly sweep, so no ZIP outlives the posted 24 hours (retention schedule row `data_exports`). A deletion of the family's data that lands while a ZIP is still being written is caught after the upload: its object is queued and deleted (`ArchiveInterruptedError`). Deleting a child, a withdrawal deletion, an inactive-account deletion or the whole account deletes the family's ZIP in the same batch. A family on legal hold keeps its ZIP until the hold ends, like every other deletion. **Interim, pending attorney review**: the 24 hours, the limits, and whether a legal hold should keep the parent's temporary copy.

## Legal hold

`family.legal_hold` (set and cleared by staff with the legal-hold CLI, SS-167; no screen yet; see [legal-hold.md](legal-hold.md)) pauses every deletion of the family's data, for the SS-108 and SS-109 cases where a law requires us to keep evidence (18 U.S.C. §2258A(h): a reported provider preserves the report's contents for a year). While it is set:

- a parent's own deletion is refused (`DeletionOnHoldError`) with a generic message, "We can’t delete this right now. Please contact us and we’ll help.", never the reason, so nothing tips anyone off about a report;
- the withdrawal deletion skips the family, keeps it scheduled, logs `retention.withdrawal.held` (warn, a count) and tries again each night;
- every deleting statement re-checks the flag in SQL when its batch runs, so a hold set mid-request still stops it.

Interim, pending attorney review **[ATTORNEY]**: whether a hold should block a parent's request outright or only keep the held items, and what the parent is told.

## Deletion after consent is withdrawn

Interim legal position (SS-112, pending attorney review **[ATTORNEY]**): withdrawing VPC stops all collection and use at once (SS-61), then all the family's child data is deleted 30 days later. COPPA §312.6(a)(2) lets the parent refuse further use and direct deletion, and §312.10 allows keeping data only while it serves its purpose; after a withdrawal none remains.

| When | What happens | Where |
|---|---|---|
| Withdrawal | The same D1 batch that revokes VPC writes a `withdrawal_deletion` row (`scheduled`, `delete_after` = 30 days, `withdrawalGraceDays` in `packages/policy/src/retention.ts`) and a `child_data.deletion_scheduled` audit row, only if VPC was still granted then | `revokeParentalConsent`, `scheduleWithdrawalDeletion` |
| Days 0–30 | The dashboard and `/settings/consent` show the date. Review, download and delete all keep working | `scheduledDeletionFor` |
| Day 1, day 23 | The retention job emails each verified parent (`withdrawalReminderDays`): no child names, the date, how to keep or download it. One email a night per family; a day-23 email replaces a day-1 one that never went out. Each sent email writes `child_data.deletion_notice_sent` | `sendWithdrawalReminders`, rule `withdrawal-reminders` |
| Consent given again | The same batch that records VPC cancels the row (`cancelled`) and writes `child_data.deletion_cancelled`. Separate consents stay off, as after any withdrawal | `recordParentalConsent`, `cancelWithdrawalDeletion` |
| Day 30 | The retention job deletes every child profile of the family with everything linked to it (as a parent's deletion does, R2 objects included), marks the row `completed` and writes `child_data.deleted_after_withdrawal` and one `child_profile.deleted` (reason `consent_withdrawn`) per child. Every statement re-checks, when the batch runs, that the row is still scheduled, VPC wasn't given again and no hold is set | `purgeWithdrawnChildData`, rule `withdrawal-deletions` |
| After | The parent gets a "we've deleted" email, but only once no R2 object of the family is left in the deletion queue, from this deletion or an earlier one (if R2 failed, the email waits for the media purge). The parent account, consent records and the audit log stay | `sendWithdrawalReminders` |

**Email.** The job sends through the `EmailSender` abstraction (`workers/jobs/src/email.ts`), the same interface as the web app's account email. The provider is Plunk (SS-170, [email.md](email.md)); it is on where the `PLUNK_SECRET_KEY` and `EMAIL_FROM` secrets are set, and no environment has them yet. Without a sender the reminders **fail safe**: nothing is sent or marked, the job logs `retention.reminder.skipped` (warn, a count, `reason: email_not_configured`), and the deletion still runs on day 30. A send that throws fails the rule, which retries and alerts.

**Who may run it.** Only the retention system actor, and only while the family has no VPC (`childData.remindWithdrawn`, `childData.purgeWithdrawn`: `consent_granted` otherwise).

## Revoking consent per purpose

The dashboard shows the same separate-consent toggles as `/settings/consent` (SS-62), behind the grown-up PIN. Turning one off writes a `revoked` consent row and a `consent.revoked` audit row, and the policy refuses that purpose's actions from the next request (`decide`, [consent.md](consent.md#separate-consent-toggles-ss-62)). The toggles come back to the page they were changed on (`returnTo`, from a fixed list). Withdrawing VPC altogether stays on `/settings/consent`.

## The media deletion queue

`media_deletion` holds R2 keys waiting to be deleted: the key (a prefix and a random UUID), the request that queued it, when, and the family's ID (no foreign key, so it outlives the family) so a legal hold set later still stops the purge. No child or content. The nightly retention sweep (`workers/jobs`, 08:17 UTC, SS-177's hourly trigger) runs the `deleted-media` rule as the **retention system actor**, which the policy allows `media.purge` and nothing else. It deletes every queued object, oldest first, then its row, skipping families on legal hold until the hold is lifted. Any R2 or D1 error fails the rule, so the sweep retries and, after its last retry, dead-letters and alerts (`retention.rule.failed`, `job.dead_lettered`; [background-jobs.md](background-jobs.md)).

An upload still in flight when its asset is deleted can write its object after the purge ran. So when an upload's final update finds its row gone, it queues its own key and deletes the object (`writeSignedMedia`); if R2 fails there, the nightly sweep deletes it.

## Timeframe

| Where | Gone |
|---|---|
| The app and D1 | At once |
| R2 | In the same request, or by the next nightly sweep |
| Backups (D1 Time Travel and nightly exports) | Within 30 days, as they roll off ([backups.md](backups.md)). A restore re-applies deletions: replay the `child_profile.deleted` audit rows made since the restore point |

The posted window for deletion requests is "within 7 days, and always within 30" (the `deletion_requests` row of the retention schedule; interim legal positions, SS-115). The rows go at once; the nightly `deletion-window` rule alerts (`retention.deletion.overdue`) on any file still queued after 7 days, so the 30-day limit is never reached silently. See [retention.md](retention.md). **[ATTORNEY]**

## Monitoring

Every rule logs `retention.rule.completed` with its count; a failing rule logs `retention.rule.failed` (error, alert) and fails the sweep, which retries and, after its last retry, dead-letters (`job.dead_lettered`, alert). Warnings worth a look: `retention.withdrawal.held`, `retention.withdrawal.files_pending`, `retention.reminder.skipped` (expected only while email is off in that environment, [email.md](email.md); after the secrets are set it shouldn't appear). See [background-jobs.md](background-jobs.md#alerts).

## Tests

- Policy: `childData.review`, `childProfile.delete` (now behind the PIN) and `media.purge` rows and the `retention` subject column in `packages/policy/test/exhaustive.authz.test.ts`, cases in `matrix.authz.test.ts`.
- Data access: `packages/db/test/access/childData.authz.test.ts` (local D1 and R2: allowed, denied, cross-family, after a withdrawal, an R2 outage and the nightly purge) and `withdrawal.authz.test.ts` (scheduling, cancelling, reminders with and without a sender, the day-30 deletion, legal hold, the consent race, export).
- Jobs: `workers/jobs/src/handlers/retention.authz.test.ts` (the three rules on a local D1 and R2).
- Routes: `app/(parent)/settings/privacy/page.authz.test.tsx`, `export/route.authz.test.ts`, `lib/privacy/actions.authz.test.ts`; E2E: `e2e/privacy.spec.ts`.
- Whole-account deletion (SS-165): `packages/db/test/access/accountDeletion.authz.test.ts` (real Better Auth sessions on a local D1 and R2: allowed, without VPC, no PIN, wrong password and lockout, kid mode, cross-family, an R2 outage, a legal hold released by the SS-167 expiry rule, a failed request resumed, the closed-account periods), the `account-deletions` and `closed-accounts` cases in `workers/jobs/src/handlers/retention.authz.test.ts`, the policy rows (`family.delete`, `retention.deleteAccount`, `retention.purgeClosedAccount`), `packages/policy/test/retention.test.ts`, and E2E `e2e/account-deletion.spec.ts`.
