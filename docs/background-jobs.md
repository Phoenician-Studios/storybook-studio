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

The `vendor-submit` handler is a skeleton until its ticket lands: a message sent to it today retries and dead-letters (and alerts). Nothing enqueues to it yet.

**`ai-jobs` (SS-83): Magic Polish, and page pictures (SS-237), which `requestPagePictureAction` sends the same way.** `requestMagicPolishAction` in the web app sends `{ kind: "ai-jobs.run", aiRequestId }` (a `magic_polish_request` ID, nothing else). The handler runs as the `ai` system actor (`magicPolish.run` only, with VPC and ai_features), re-checks the request, the child's AI level, the flags and the quota, makes the missing versions through the AI client and stores them held until image moderation passes them. A provider failure or a full quota with fewer than 2 versions (1 for a page picture) throws, so the queue retries (2 retries); a refusal or a denial is acked. It needs the AI Gateway secrets on the jobs Worker ([ai-gateway.md](ai-gateway.md#magic-polish-ss-83)).

## Print rendering (SS-97)

`print-render.render` messages carry a `printJobId` only. The handler (`workers/jobs/src/handlers/print-render.ts`) acts as the `print` system actor, which the policy confines to `printJob.render` and refuses while the family has no VPC.

1. **Gate, on the server, every run.** `startPrintRender` re-checks the book when the job runs, in the same UPDATE that claims it: the book is `approved` (or `printed`, for a reprint); no open moderation flag holds it (fan art, unsafe images, story text, user reports; a dropped AI output and a personal-information flag the parent kept for a private print, SS-173, don't); no staff review hold; the family isn't on legal hold. A blocked job is acked, logged as `print.render.blocked` (warn) with a reason code (`not_approved`, `flagged`, `review_hold`, `legal_hold`, `job_closed`, `picture_hidden`), and stays `queued` for a later message. While image moderation is on, an unchecked picture blocks it as `picture_unchecked`, logged at error level with `alert: true`, because it won't clear until someone checks the picture (SS-184, [image-moderation.md](image-moderation.md)). A denial (for example, consent withdrawn) is acked and alerts (`print.render.denied`).
2. **Layout.** `src/print/html.ts` builds the interior and the one-piece cover from `packages/book-layout` only: `pageGeometry`, `planInterior` (the page order the flipbook preview, SS-94, must also use), `coverGeometry` (spine from the page count) and the keepsake pages. Pictures and the theme fonts (Fredoka and Atkinson Hyperlegible, OFL, from the same `@fontsource` files the editor self-hosts, generated into `src/print/fonts.generated.ts` by `scripts/generate-print-fonts.mjs`) are inline; nothing is fetched. AI pictures carry the "AI helper" label on every printed page they appear on (each half of a spread); children appear by nickname and age band only, grown-ups as "A grown-up".
3. **Print checks** (SS-95, `src/print/layoutChecks.ts`): before rendering, the same `preflightBook` the parent's print-checks screen runs, with each picture measured from its bytes. A blocking issue (a picture under `BLOCKING_DPI` at its printed size, words outside the safe area, too many pages) fails as `layout_<code>`; warnings were the parent's to accept and don't stop the print.
4. **Render.** `src/print/renderer.ts`: Browser Rendering through the `BROWSER` binding, one browser per job for both documents, closed in `finally`; JavaScript off and every non-`data:` request refused. CI and unit tests use a fake renderer (`test/print-fakes.ts`) and never call the service.
5. **Preflight** (`src/print/preflight.ts`, pdf-lib): page count, each page's size with bleed (to half a point), every font embedded, and the theme's fonts among them (a browser that fell back to other fonts fails as `font_substituted`). Before printing, the renderer also measures every box of words (`data-fit`) once the fonts have loaded; text that doesn't fit its box fails as `text_overflow` instead of being cut off. Any picture that didn't decode (a corrupt or truncated drawing or cover image) fails as `image_failed` instead of printing a blank space. It then sets each page's TrimBox and BleedBox. A failure marks the job `preflight_failed` and alerts (`print.preflight_failed`, codes only).
6. **Store.** `savePrintRender` writes both PDFs to R2 (random `media/` keys, read only through signed URLs), points `print_job.pdf_asset_id` and `cover_pdf_asset_id` at them and marks the job `rendered`, re-checking the gate in that same write. If a flag or hold landed while Chromium ran, the new files are deleted again.

**The print spec** (`packages/book-layout/src/printSpec.ts`) is a typed config per product: trim, 300 DPI, 0.125 in bleed, safe area, page-count limits, spine per page and hardcover wrap. All values are **interim until the POD vendor is chosen (SS-99)**; the default is an 8.5 × 8.5 in square hardcover. Swap them for the vendor's in one PR; `assertSpecMatchesLayout` fails if the spec and the editor's layout stop agreeing.

**Free-plan limits.** Browser Rendering's free plan gives 10 browser-minutes a day and 3 browsers at once. One browser per job and `max_concurrency: 2` on the queue keep within that. Past the daily allowance, launching fails, the message retries with backoff and then dead-letters (alert). Don't enable a paid plan to get past it; that is a product and cost decision.

Nothing enqueues print jobs yet: checkout (a later ticket) creates the `print_job` row and sends the message.

## The parent's PDF (SS-104)

The print-render queue also carries `print-render.book-pdf` messages (a `bookPdfId` only), sent by the web app when a parent asks for a PDF of an approved book. `src/handlers/book-pdf.ts` handles them as the same `print` actor: `startBookPdfRender` (the gate, at the revision the parent asked for), `buildScreenDocument` (`src/print/screen.ts`: trimmed pages, covers as single pages, from the same pieces as print), one browser session, a light preflight (no bleed), then `saveBookPdf` to `export/`. Logs: `book_pdf.completed` (info), `book_pdf.blocked` (warn, reason code), `book_pdf.failed` and `book_pdf.denied` (error, alert). It shares the queue's concurrency and Browser Rendering's free-plan minutes with print. The hourly cron deletes expired and out-of-date PDFs with the ZIPs (`retention.book_pdfs.completed`). See [book-pdf.md](book-pdf.md).

## Retention cron

`workers/jobs` has one Cron Trigger per environment, `17 * * * *` (hourly at minute 17, SS-177): the Workers Free plan allows 5 Cron Triggers per account, so the jobs share it and `src/scheduled.ts` runs the ones due that hour (`cronTasksAt` in `src/queues.ts`). The ZIP clean-up runs first each hour, so a slow backup can't delay it. A job that fails doesn't stop the ones after it; the run still fails, so Workers reports it. In the 08:00 UTC hour (08:17 UTC, the small hours in the US) it runs the nightly retention sweep, which enqueues one `retention.sweep` message; the retention consumer runs every rule in `retentionRules` (`workers/jobs/src/handlers/retention.ts`) as the retention system actor (`{ kind: "system", job: "retention" }`), which the policy confines to its retention actions. Rules so far:

| Rule | What | Since |
|---|---|---|
| `legal-hold-expiry` | First in the sweep: ends legal holds past their expiry, so the deletions they paused run the same night, and deletes hold records 3 years after the hold ended (`expireLegalHolds`, `purgeLegalHoldRecords`). Logs counts only (`retention.legal_hold.expired`). See [legal-hold.md](legal-hold.md) | SS-167 |
| `withdrawal-deletions` | Deletes all the child data of families whose consent withdrawal is 30 days old, unless they consented again or are on legal hold (`purgeWithdrawnChildData`) | SS-66 |
| `withdrawal-reminders` | The day-1 and day-23 reminders and the "deleted" email (`sendWithdrawalReminders`). Sends through Plunk where the secrets are set ([email.md](email.md)); fails safe without them: logs `retention.reminder.skipped` | SS-66 |
| `deleted-media` | Deletes the R2 objects queued in `media_deletion` by a deletion whose own R2 delete failed (`purgeDeletedMedia`, action `media.purge`). Needs the `MEDIA` binding (the web app's media bucket) | SS-66 ([privacy-dashboard.md](privacy-dashboard.md#the-media-deletion-queue)) |

SS-115 adds a rule for every other row of the published retention schedule that has a time limit: warnings, untouched drafts, inactive accounts, raw uploads, narration after the toggle goes off, resolved moderation flags, expired sign-in records and the deletion-window check. The full list, with what each deletes and why some rows have no rule, is in [retention.md](retention.md). A failing rule fails the sweep, so it retries and, in the end, dead-letters and alerts. Each rule's counts go to Workers Analytics Engine (`RETENTION_METRICS`, no IDs).

## Backup cron (SS-35)

In the 09:00 UTC hour (09:17 UTC, after the retention sweep), the same trigger exports the environment's D1 database to its private backups bucket and deletes exports older than 30 days. It runs in the scheduled invocation itself, not through a queue: a failure alerts (`backup.failed`) and the next night tries again. See [backups.md](backups.md).

## AI Gateway log cron (SS-168)

In the 10:00 UTC hour (10:17 UTC, after the backup), the same trigger deletes the environment's AI Gateway log entries created more than 30 days before (`retentionPeriods.aiGatewayLogDays`), with one call to the AI Gateway logs API (`DELETE /accounts/{account}/ai-gateway/gateways/{AI_GATEWAY_ID}/logs`, filter `created_at lt <cutoff>`, limit 10,000: the gateway's whole cap). It runs in the scheduled invocation, not through a queue, and touches no D1. It needs the `AI_GATEWAY_LOGS_TOKEN` secret (an API token with **Account → AI Gateway → Edit** only, on this account) and `CF_ACCOUNT_ID` (passed at deploy). Until both are set it fails every night with `retention.ai_gateway_logs.failed` (`missing` names the setting). A failure alerts and the next night tries again. See [retention.md](retention.md) and [ai-gateway.md](ai-gateway.md#logs-interim-pending-attorney-review).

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
| `retention.ai_gateway_logs.failed` | The nightly AI Gateway log deletion failed or isn't configured (SS-168): `missing` names an unset setting, `status` the API's HTTP status |

Failed scheduled runs (for example the cron couldn't enqueue the sweep) show up as failed invocations.

**Getting notified (one-time set-up per account, by a person):** in the Cloudflare dashboard, turn on **Workers Issues** for `storybook-studio-jobs-<env>` (Workers & Pages → the Worker → Observability → Issues) and add an **Issues automation** with an occurrence threshold of 1 that sends to the team's chosen destination (email or webhook). Issues picks up error-level logs and failed invocations. For a count-based alert (for example "any `job.dead_lettered` in 15 minutes"), add a Workers Observability **Monitor** on `event = "job.dead_lettered"`. The destination is not in this repo because it is a contact detail.

## Redriving a dead letter

1. Find the `job.dead_lettered` line in the jobs Worker's logs (filter on `event`). Fix the cause first.
2. Re-send its `job` object to the source queue (`sourceQueue`) with a new `jobId` and `enqueuedAt`, from the Cloudflare dashboard (Queues → the queue → Messages → Send) or `wrangler queues` from CI. Handlers are idempotent, so a repeat is safe.

Dead letters are not stored anywhere else: the DLQ consumer acks them after logging, and Workers Logs keeps them only for its retention period. A durable dead-letter store (with its own retention) can be added later if redrives need more than the log window.

## Deploying

The Deploy workflow deploys `workers/jobs` right after `apps/web` for each environment (`npm run deploy:<env>` at the root runs both). The first deploy attaches the consumers and the DLQs to the queues, so the deploy token needs **Queues: Edit** in addition to Workers Scripts. Since SS-35 the jobs Worker is also bound to the environment's D1 database and backups bucket, and since SS-66 to its media bucket (`MEDIA`, the same bucket as the web app's), so the deploy token needs R2 access to it (it already has it for the web app). `npm run check:worker` dry-runs both Workers for every environment in CI.
