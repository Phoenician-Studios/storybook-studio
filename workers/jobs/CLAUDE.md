# workers/jobs/CLAUDE.md

The background jobs Worker (SS-33): queue consumers for print rendering, vendor order submission, AI jobs and retention, the dead-letter alert, one hourly Cron Trigger (SS-177) that runs the nightly retention sweep, the nightly database backup (SS-35, [docs/backups.md](../../docs/backups.md)), the nightly deletion of AI Gateway log entries older than 30 days (SS-168) and the hourly clean-up of the parents' download ZIPs (SS-166). The root `CLAUDE.md` rules apply here in full. Operations (alerts, redriving, deploys) are in [docs/background-jobs.md](../../docs/background-jobs.md).

## Layout

| Path | What |
|---|---|
| `src/queues.ts` | **Single source of truth** for queue names, retries, batch sizes, DLQs and the cron schedule |
| `src/messages.ts` | zod schemas for every queue message (IDs only, strict). `@storybook-studio/jobs/messages` for producers |
| `src/consumer.ts` | Validates each message, runs its handler, acks or retries it with exponential backoff |
| `src/index.ts` | Worker entry: routes a batch by queue name, and the cron to `scheduled.ts` |
| `src/scheduled.ts` | The one hourly trigger (SS-177): runs the jobs due that hour (`cronTasksAt` in `queues.ts`), each isolated, and fails the run if any failed |
| `src/print/` | Print rendering (SS-97): `html.ts` (the documents, from packages/book-layout only), `screen.ts` (the parent's screen PDF, SS-104: trimmed pages from the same pieces), `renderer.ts` (the `PdfRenderer` interface and Browser Rendering, one browser per job, closed in `finally`), `preflight.ts` (pdf-lib: page count, sizes with bleed, embedded fonts; stamps Trim and Bleed boxes), `pictureRule.ts` (SS-184: while the family's `image-moderation` flag is on, every picture must have passed moderation before it prints). Tests use the fake in `test/print-fakes.ts` |
| `src/handlers/` | One module per job type, plus `dead-letter.ts` (alerts), `retention-cron.ts`, `backup-cron.ts` (the nightly D1 export, as the backup system actor), `data-export-cron.ts` (the hourly clean-up of the parents' download ZIPs, SS-166, and book PDFs, SS-104, as the retention system actor), `book-pdf.ts` (the parent's screen PDF, SS-104, `print-render.book-pdf` messages, called from `print-render.ts`) and `ai-gateway-logs-cron.ts` (SS-168: deletes AI Gateway log entries older than 30 days through `src/ai-gateway-logs.ts`; no D1, no family data, so no system actor and exempt from authorization tests) |
| `src/runtime.ts` | Structural types for the Workers runtime pieces used (batches, messages, producers, `Env`) |
| `src/log.ts` | Structured JSON logs, scrubbed by `@storybook-studio/observability`; error level is what alerts |
| `.dev.vars.example` | Placeholder local secrets (`AI_GATEWAY_LOGS_TOKEN`, `D1_EXPORT_API_TOKEN`). Copy to `.dev.vars` (gitignored) |
| `wrangler.jsonc` | Consumers, DLQs, the crons, the retention producer, the D1 binding, the backups bucket, the media bucket (SS-66) and the `RETENTION_METRICS` Analytics Engine dataset (SS-115), per environment (local, dev, staging, production) |
| `authz-exempt.json` | Entry points with no data access, so no authorization test yet (see below) |
| `test/wrangler-config.test.ts` | Fails when `wrangler.jsonc` (here and in `apps/web`) drifts from `src/queues.ts` |

## Rules

- **No direct D1 or R2.** Handlers call `@storybook-studio/db/access`, which goes through `can(actor, action, resource)`. The ESLint `dataAccessBoundary` blocks the schema, Drizzle and `cloudflare:workers` env here. The `DB`, `BACKUPS` (SS-35) and `MEDIA` (SS-66) bindings are passed straight to the data-access modules, never queried here.
- **Jobs have no user session.** A job acts as a `system` actor (`packages/policy`, SS-35), built from the cron schedule, never from a message. Each job may do only the actions in `systemJobActions`: the backup job `database.backup`, the retention job (SS-66) `media.purge`, `childData.remindWithdrawn` and `childData.purgeWithdrawn` (the last two only while the family has no VPC), `aiQuota.purgeExpired` (SS-34), and the SS-115 schedule actions `retention.purgeFamilyData`, `retention.warnFamily`, `retention.purgeNarration` (only while narration is off) and `retention.purgeSessions`, the SS-167 legal-hold actions `legalHold.expire` and `legalHold.purgeRecords`, the SS-165 account-deletion actions `retention.deleteAccount` and `retention.purgeClosedAccount`, `retention.purgeDataExports` (SS-166, the parents' download ZIPs), `retention.purgeBookPdfs` (SS-104, the parents' book PDFs), `retention.purgeWaitlist` (SS-45, waitlist addresses past their period), `retention.deleteEmailContacts` (SS-180, the parents' contacts at Plunk); and the print job (SS-97) only `printJob.render`, and only while the family has VPC. A new job or action gets its matrix tests first; don't bypass `authorize()`.
- **Authorization tests.** The coverage check (`npm run check:authz-coverage`) scans `src/index.ts` and every module in `src/handlers/`. Each needs `<name>.authz.test.ts` next to it (allowed, denied and cross-family cases) or an entry in `authz-exempt.json`. An exempt module that reaches `@storybook-studio/db` fails the check.
- **Messages carry IDs only.** Never put story text, drawings, names, PINs, addresses or tokens in a message: load them in the handler through the data-access layer. Schemas are `z.strictObject`, so extra fields are rejected. Bump `v` and keep reading the old version when a schema changes.
- **Validate at the boundary.** Every message is parsed with its zod schema before a handler runs. An invalid message can never succeed: it's acked and logged as `job.rejected` (error level, alerts), without its body.
- **Re-check at run time.** A job may run hours after it was enqueued. Re-check consent, the child's AI level and the book's state in the handler, not only when enqueuing.
- **Handlers are idempotent.** Delivery is at least once; a retry can follow a partial success. Use `jobId` to make side effects (vendor orders, deletions) safe to repeat.
- **Never log child content or personal information.** Log IDs, counts, queue names and error class names only (`errorName()`), never `error.message` or a message body.
- **Retention is a product feature.** The sweep must fail (and so retry and alert) when a rule fails; never swallow a deletion error. Each rule names the schedule rows it `enforces`; `test/retention.test.ts` fails if a row of `retentionSchedule` has no rule and no `notEnforcedByJob` reason, so a new row needs a rule (with tests in `src/handlers/retention.authz.test.ts` and `packages/db/test/access/retention.authz.test.ts`) or a reason. Deletions that need a warning check in SQL that it was recorded `minimumWarningDays` before. Email goes through the `Mailer` in `src/email.ts`: Plunk (`packages/email`) where the `PLUNK_SECRET_KEY` and `EMAIL_FROM` secrets are set, none elsewhere (no environment has them yet), and then the reminder and warning-email rules fail safe and log; warnings wait in the `retention_warning` outbox. No real Plunk call in tests: pass a fake `fetch` to `mailerFor(env, fetch)` or `contactDeleterFor(env, fetch)`. The `email-contacts` rule (SS-180) deletes parents' Plunk contacts through `contactDeleterFor`; contacts due with Plunk off, or a failed call, fail the rule. See [docs/email.md](../../docs/email.md). See [docs/retention.md](../../docs/retention.md).
- **Browser Rendering (SS-97):** never call the real service in tests or CI (use the fake renderer). Keep one browser per job, closed in `finally`, and the print-render queue's concurrency between 1 and 3 (the free plan allows 3 browsers and 10 browser-minutes a day). Never enable a paid plan. See [docs/background-jobs.md](../../docs/background-jobs.md#print-rendering-ss-97).
- **AI Gateway logs (SS-168).** The job calls only the logs DELETE endpoint with a `created_at` filter. Never list or read log entries, and never log the token, a response body or an error message. The token (`AI_GATEWAY_LOGS_TOKEN`) has AI Gateway Edit only; a missing token or a refused call fails loudly (error log with `alert: true`, failed `ai-gateway-logs` metric, rethrown). Tests stub `fetch`; never call the real API in tests or CI.
- **One Cron Trigger per environment (SS-177).** The Workers Free plan allows 5 per account across dev, staging and production. Don't add a trigger: add the job to `cronTasksAt` in `src/queues.ts` and `cronTaskHandlers` in `src/scheduled.ts` instead.
- **Changing a queue:** edit `src/queues.ts`, `wrangler.jsonc` for every environment (and `apps/web/wrangler.jsonc` producers), then run `npm test`. A new queue also needs creating in Cloudflare for dev, staging and production (with its `-dlq`) before the deploy.

## Commands (run from the repo root)

| Task | Command |
|---|---|
| Tests | `npm test` (or `npm test --workspace workers/jobs`) |
| Dry-run bundle for every environment | `npm run check:worker` |
| Run locally (Miniflare queues, cron via `/__scheduled`) | `npx wrangler dev --test-scheduled` in `workers/jobs` |
| Deploy | CI only (`.github/workflows/deploy.yml`), with the web app |
