# Background jobs: queues, dead-letter queues and cron (SS-33)

Print rendering, vendor order submission, asynchronous AI work and retention run on Cloudflare Queues, consumed by the `workers/jobs` Worker. Every job queue has retries and a dead-letter queue (DLQ), and every message that lands in a DLQ raises an alert. A nightly Cron Trigger starts the retention sweep. Code and rules: [workers/jobs/CLAUDE.md](../workers/jobs/CLAUDE.md).

## Queues

Each environment has its own queues: `storybook-studio-<env>-<queue>` and `storybook-studio-<env>-<queue>-dlq`, for `dev`, `staging` and `production` (created in the Cloudflare account; `local` uses Miniflare). Settings live in `workers/jobs/src/queues.ts`.

| Queue | Producer | Batch | Retries | Base retry delay | Concurrency |
|---|---|---|---|---|---|
| `print-render` | `apps/web` (`PRINT_RENDER_QUEUE`) | 1 | 3 | 60 s | 2 |
| `vendor-submit` | `apps/web` (`VENDOR_SUBMIT_QUEUE`) | 5 | 5 | 300 s | 2 |
| `ai-jobs` | `apps/web` (`AI_JOBS_QUEUE`) | 5 | 2 | 30 s | 5 |
| `retention` | `workers/jobs` cron (`RETENTION_QUEUE`) | 1 | 3 | 600 s | 1 |

A failed message is retried with exponential backoff (base delay × 2^(attempt − 1), at most 12 hours). After the last retry Cloudflare moves it to the queue's DLQ. Messages are acked or retried one at a time, so one failure doesn't redeliver the rest of the batch.

Messages hold IDs only (`workers/jobs/src/messages.ts`, strict zod schemas). Handlers load anything else through `@storybook-studio/db/access`. So no queue, DLQ or log line ever holds child content.

The handlers for `print-render`, `vendor-submit` and `ai-jobs` are skeletons until their tickets land: a message sent to them today retries and dead-letters (and alerts). Nothing enqueues to them yet.

## Retention cron

`workers/jobs` has one Cron Trigger, `17 8 * * *` (08:17 UTC, the small hours in the US). It enqueues one `retention.sweep` message; the retention consumer runs every rule in `retentionRules` (`workers/jobs/src/handlers/retention.ts`) as the retention system actor (`{ kind: "system", job: "retention" }`), which the policy confines to its retention actions. Rules so far:

| Rule | What | Since |
|---|---|---|
| `legal-hold-expiry` | First in the sweep: ends legal holds past their expiry, so the deletions they paused run the same night, and deletes hold records 3 years after the hold ended (`expireLegalHolds`, `purgeLegalHoldRecords`). Logs counts only (`retention.legal_hold.expired`). See [legal-hold.md](legal-hold.md) | SS-167 |
| `withdrawal-deletions` | Deletes all the child data of families whose consent withdrawal is 30 days old, unless they consented again or are on legal hold (`purgeWithdrawnChildData`) | SS-66 |
| `withdrawal-reminders` | The day-1 and day-23 reminders and the "deleted" email (`sendWithdrawalReminders`). Fails safe without an email sender: logs `retention.reminder.skipped` | SS-66 |
| `deleted-media` | Deletes the R2 objects queued in `media_deletion` by a deletion whose own R2 delete failed (`purgeDeletedMedia`, action `media.purge`). Needs the `MEDIA` binding (the web app's media bucket) | SS-66 ([privacy-dashboard.md](privacy-dashboard.md#the-media-deletion-queue)) |

SS-115 adds a rule for every other row of the published retention schedule that has a time limit: warnings, untouched drafts, inactive accounts, raw uploads, narration after the toggle goes off, resolved moderation flags, expired sign-in records and the deletion-window check. The full list, with what each deletes and why some rows have no rule, is in [retention.md](retention.md). A failing rule fails the sweep, so it retries and, in the end, dead-letters and alerts. Each rule's counts go to Workers Analytics Engine (`RETENTION_METRICS`, no IDs).

## Backup cron (SS-35)

A second Cron Trigger, `41 9 * * *` (09:41 UTC, after the retention sweep), exports the environment's D1 database to its private backups bucket and deletes exports older than 30 days. It runs in the cron invocation itself, not through a queue: a failure alerts (`backup.failed`) and the next night tries again. See [backups.md](backups.md).

## Alerts

Everything that needs a person is logged at **error** level, with `"alert": true`, in the jobs Worker's Workers Logs (observability is on):

| Event | When |
|---|---|
| `job.dead_lettered` | A message arrived in a DLQ (the DLQ consumer logs it, then acks it). Includes the job envelope (IDs only) for redriving |
| `job.rejected` | A message failed validation. It is acked without retrying; its body is not logged |
| `retention.rule.failed` | A retention rule threw during the sweep (for example a deletion error, or a withdrawal reminder or warning email that failed to send) |
| `retention.deletion.overdue` | Files a deletion left in the media queue for more than 7 days (the posted target; the limit is 30), not on legal hold (SS-115) |
| `queue.unknown`, `cron.unknown` | The Worker got a batch or a cron it isn't configured for |
| `backup.failed` | The nightly database backup failed or isn't configured ([backups.md](backups.md)) |

Failed scheduled runs (for example the cron couldn't enqueue the sweep) show up as failed invocations.

**Getting notified (one-time set-up per account, by a person):** in the Cloudflare dashboard, turn on **Workers Issues** for `storybook-studio-jobs-<env>` (Workers & Pages → the Worker → Observability → Issues) and add an **Issues automation** with an occurrence threshold of 1 that sends to the team's chosen destination (email or webhook). Issues picks up error-level logs and failed invocations. For a count-based alert (for example "any `job.dead_lettered` in 15 minutes"), add a Workers Observability **Monitor** on `event = "job.dead_lettered"`. The destination is not in this repo because it is a contact detail.

## Redriving a dead letter

1. Find the `job.dead_lettered` line in the jobs Worker's logs (filter on `event`). Fix the cause first.
2. Re-send its `job` object to the source queue (`sourceQueue`) with a new `jobId` and `enqueuedAt`, from the Cloudflare dashboard (Queues → the queue → Messages → Send) or `wrangler queues` from CI. Handlers are idempotent, so a repeat is safe.

Dead letters are not stored anywhere else: the DLQ consumer acks them after logging, and Workers Logs keeps them only for its retention period. A durable dead-letter store (with its own retention) can be added later if redrives need more than the log window.

## Deploying

The Deploy workflow deploys `workers/jobs` right after `apps/web` for each environment (`npm run deploy:<env>` at the root runs both). The first deploy attaches the consumers and the DLQs to the queues, so the deploy token needs **Queues: Edit** in addition to Workers Scripts. Since SS-35 the jobs Worker is also bound to the environment's D1 database and backups bucket, and since SS-66 to its media bucket (`MEDIA`, the same bucket as the web app's), so the deploy token needs R2 access to it (it already has it for the web app). `npm run check:worker` dry-runs both Workers for every environment in CI.
