# Database backups and restore runbook (SS-35)

Two layers protect each environment's D1 database:

| Layer | What | Kept for | Restores |
|---|---|---|---|
| **D1 Time Travel** | Point-in-time restore, built into D1 | 30 days (Workers Paid; fixed by Cloudflare) | The same database, in place, to any minute in the window |
| **Nightly export to R2** | A full SQL dump in the environment's private `storybook-studio-<env>-backups` bucket | **30 days**, then deleted | A new, empty database, or another account if needed |

R2 media (drawings, uploads, audio, PDFs) is not exported: R2 is already durable, and media is deleted by the retention jobs (SS-115). Code: `packages/db/src/access/backups/`, `workers/jobs/src/handlers/backup-cron.ts`.

## The nightly export

- **When:** 09:17 UTC (the 09:00 UTC run of the jobs Worker's hourly trigger `17 * * * *`, SS-177), the hour after the 08:17 UTC retention sweep, so data deleted that night isn't copied into the new export.
- **How:** the jobs Worker acts as the backup **system actor**. The policy allows it `database.backup` and nothing else (`packages/policy`). It calls the D1 export API, waits for the dump, and streams it to `d1/<timestamp>.sql` in the backups bucket. Object keys hold a timestamp only.
- **Retention:** each run first deletes exports older than 30 days. The bucket's lifecycle rule ("Delete D1 backups after 30 days", prefix `d1/`) is the backstop. Both are set in dev, staging and production.
- **Failure:** any failure is logged as `backup.failed` (error level, `alert: true`) and fails the scheduled run, so Workers Issues reports it. The run isn't retried; Time Travel covers the gap, and the next night tries again.
- **Bucket:** private. No public access, no `r2.dev` URL, no custom domain. Only the jobs Worker is bound to it.

### One-time set-up per environment (by a person)

The export API needs a Cloudflare API token. Until it is set, the backup fails closed and alerts every night.

1. In the Cloudflare dashboard, create an API token with **Account → D1 → Edit**, for the Storybook Studio account only. Nothing else.
2. From `workers/jobs`: `npx wrangler secret put D1_EXPORT_API_TOKEN --env <dev|staging|production>`. Use a different token per environment if possible.
3. The account ID reaches the Worker at deploy time (`--var CF_ACCOUNT_ID`, from the `CLOUDFLARE_ACCOUNT_ID` secret in CI). The database ID is the `D1_DATABASE_ID` var in `workers/jobs/wrangler.jsonc`.
4. After the next 09:17 UTC run, check the jobs Worker's logs for `backup.completed`.

## Backups and deletion

Backups hold every family's data, so they follow the retention rules:

- Nothing is kept past 30 days, in the bucket or in Time Travel. The posted retention schedule says so (the `backups` row, and on `/privacy` and the direct notice: "Deleted information can stay in our backups for up to 30 days"). **[ATTORNEY]** (SS-115)
- **A restore can bring back deleted data.** After any restore, before the database serves traffic again, re-apply every deletion made since the restore point: run the retention sweep and replay the deletion requests and account deletions recorded in `audit_log` after the restore point: `child_profile.deleted` (a parent's deletion, a withdrawal's, or an inactive account's), `child_data.deleted_after_withdrawal` (SS-66; [privacy-dashboard.md](privacy-dashboard.md)), `child_data.deleted_inactive` and `book.deleted_untouched` (SS-115; [retention.md](retention.md)), and `account.deleted` (a whole-account deletion, SS-165: delete the family's data again as `deleteFamilyAccount` does, keeping what `accountDeletionKeeps` lists; an `account_deletion` row restored as `pending` is finished by the next sweep). A `withdrawal_deletion` row restored as `scheduled` is deleted again by the next sweep once due; restored drafts, uploads, sign-in records and narration that are past their period are deleted again by the next sweep too. Do not skip this step.
- **A restore can lose a legal hold (SS-167).** Holds set or extended after the restore point aren't in the restored database, so the next sweep could delete what a law requires us to keep. Before running the retention sweep or serving traffic, re-apply every hold set or extended since the restore point (from the case tickets, with the legal-hold CLI), and check `npm run legal-hold -- list`. See [legal-hold.md](legal-hold.md).

## How deleted data ages out of backups

When a child's data is deleted (by the parent, after a withdrawal, or by a retention rule), it is gone from the live database and R2 that night, but copies remain in two places until they roll off:

| Copy | Holds deleted data for | Then |
|---|---|---|
| Nightly export in `storybook-studio-<env>-backups` | Up to 30 days: each export is a full dump, so data deleted on day N is in every export taken before day N | The backup job deletes exports older than 30 days each night; the bucket's lifecycle rule ("Delete D1 backups after 30 days") is the backstop |
| D1 Time Travel | Up to 30 days of point-in-time history | Cloudflare's fixed window; it can't be shortened |
| R2 media (drawings, uploads, audio) | Not backed up: deleted from R2 directly | — |

So the longest any deleted record survives is 30 days after its deletion, which is what the posted schedule says (interim legal positions, SS-115 and SS-35). The retention sweep runs at 08:17 UTC, before the 09:17 UTC export, so data deleted that night is never copied into a new export. Backups are never read to serve the app; a restore follows the runbook below, which re-applies every deletion first.

## Restore runbook

Restores run from a maintainer's machine or a one-off CI job with a token that has **D1 Edit** and **Workers R2 Storage Read**. Never from an agent session, and never with real data on a laptop longer than needed: delete the downloaded dump when you are done.

### A. Undo recent damage: Time Travel (first choice)

1. Find the restore point: `npx wrangler d1 time-travel info storybook-studio-<env> --timestamp <ISO time before the damage>`.
2. Restore in place: `npx wrangler d1 time-travel restore storybook-studio-<env> --timestamp <ISO time>`. It prints a bookmark for undoing the restore.
3. Re-apply deletions made since that time (see above).
4. Check the app (staging first).

### B. Rebuild from an export (Time Travel can't help)

1. Pick the export: `npx wrangler r2 object list storybook-studio-<env>-backups --prefix d1/` (or the dashboard), and download it: `npx wrangler r2 object get storybook-studio-<env>-backups/d1/<timestamp>.sql --file export.sql --remote`.
2. Reorder it for an empty database (Wrangler writes tables alphabetically, which breaks foreign keys on import): `node packages/db/scripts/order-dump.mjs export.sql ordered.sql`.
3. Create a new database: `npx wrangler d1 create storybook-studio-<env>-restore-<date>`.
4. Import: `npx wrangler d1 execute storybook-studio-<env>-restore-<date> --remote --file ordered.sql`.
5. Check it: table list and row counts (`SELECT count(*) FROM family`, and so on) against what you expect; `PRAGMA foreign_key_check` returns nothing.
6. Re-apply deletions made since the export was taken (see above).
7. Point the environment at it: a PR that changes `database_id` for that environment in `apps/web/wrangler.jsonc` and `workers/jobs/wrangler.jsonc` (and `D1_DATABASE_ID`), merged and deployed through CI. Keep the old database until the new one is confirmed, then delete it.
8. Delete `export.sql` and `ordered.sql`.

### The restore drill (tested in CI)

`npm run db:restore-drill` runs steps 2 and 4 locally on every PR: it applies all migrations to a throwaway local D1, adds synthetic rows, exports it with `wrangler d1 export` (the same format as the export API), reorders it, imports it into an empty local D1, and checks that schema, row counts and migration history match and foreign keys hold. Run it yourself before a real restore. Do a real drill on **dev** (path B, end to end) at least once a quarter, with the access review ([access-review.md](access-review.md)).
