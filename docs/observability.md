# Analytics, logs and alerts (SS-35)

Storybook Studio uses first-party tools only: **Workers Analytics Engine** for product metrics and **Workers Logs** (with Workers Issues) for errors. No third-party analytics, pixels, attribution or ad SDKs run anywhere, and nothing runs in the browser (product plan §7, CLAUDE.md). Code: [`packages/observability`](../packages/observability/CLAUDE.md). Backups are in [backups.md](backups.md).

## Product metrics (Analytics Engine)

Events are written on the server, by the data-access function that completes the action, with `recordProductEvent` from `@storybook-studio/observability`. There is no client-side script.

| Event | Recorded when | Dimensions | Metric (product plan §9) |
|---|---|---|---|
| `family.onboarded` | A family finishes sign-up and consent | none | Activation denominator |
| `story_plan.completed` | A story plan is finished | book mode | % of new families who finish a story plan |
| `book.completed` | A book is finished | book mode, contributors (`one` / `two_plus`) | % who finish a book; co-authoring adoption |
| `print_order.placed` | A print order is paid | copies, order total (cents) | Finished book → print order rate; average order value; extra-copy rate |

**What a data point holds:** the event name, `APP_ENV` and the dimensions above. **What it never holds:** any ID (family, parent, child, book, order), a hashed or pseudonymous ID, an IP, user agent, URL, free text or child content. The event schema is strict, so anything else is rejected. Metrics are counts and ratios of counts, not per-family funnels.

**Consent.** An event is written only when the family has granted the separate `analytics` consent (the "Product analytics" toggle under Privacy and sharing, off by default; SS-62, [consent.md](consent.md)). Without it, nothing is written. See "Open decisions" below.

**Where events are emitted.** The features that complete these actions don't exist yet (story plans, book completion, checkout). Each feature ticket calls `recordProductEvent` from its data-access function, which already holds the family's consents (`FamilyScope`), with the `ANALYTICS` binding from `apps/web/lib/bindings.ts`. A failure to write is logged as a warning and never breaks the request.

**Datasets** (created on first write): `storybook_studio_<env>_product_events` for `local`, `dev`, `staging` and `production`, bound as `ANALYTICS` in `apps/web/wrangler.jsonc`.

Data point layout, for queries:

| Column | Holds |
|---|---|
| `index1` | event name (sampling key) |
| `blob1` | event name |
| `blob2` | `APP_ENV` |
| `blob3` | book mode (`kid`, `parent`, `co`) or empty |
| `blob4` | contributors (`one`, `two_plus`) or empty |
| `double1` | 1 (count) |
| `double2` | copies (print orders) |
| `double3` | order total in cents (print orders) |

Example (Analytics Engine SQL API): books completed per mode in the last 30 days.

```sql
SELECT blob3 AS mode, SUM(_sample_interval * double1) AS books
FROM storybook_studio_production_product_events
WHERE blob1 = 'book.completed' AND timestamp > NOW() - INTERVAL '30' DAY
GROUP BY mode
```

Analytics Engine keeps data points for 3 months, then drops them.

## Landing page and waitlist counts (SS-48)

The web app counts visits to the landing page and waitlist sign-ups in its own Analytics Engine dataset, `storybook_studio_<env>_marketing_metrics` (binding `MARKETING_METRICS`), separate from product events. Code: `packages/observability/src/marketingMetrics.ts` and `apps/web/lib/marketing/metrics.ts`.

| Event | Recorded when | Dimensions | What it's for |
|---|---|---|---|
| `landing.viewed` | The landing page (`/`) is served to a browser. Bots, link previews, scripted clients and prefetches are skipped by their request headers, which are read and never stored | pricing variant | Visits; the denominator of the sign-up rate |
| `waitlist.joined` | The waitlist form sends a new confirmation email (`confirmation_sent`; a second submit before confirming counts again). Not counted: an address already on the list, one past its email limit, or a refused form | pricing variant | Sign-ups started, per variant |
| `waitlist.confirmed` | A confirmation link adds the address to the list. A used link opened again isn't counted | none | Sign-ups completed |

Pricing variants: only `none` until the pricing test (SS-46) adds its variants to `pricingVariants`. Each new value needs a row here.

**What a data point holds:** the event name, `APP_ENV` and the variant. **What it never holds:** an email address, any ID, an IP, user agent, URL, referrer, cookie or free text. The schema is strict. No script, pixel, cookie or beacon is added to the page: the count is written on the server while the page renders.

**Consent.** Not consent-gated: a visitor has no family or account to hold a consent, and an ID-free count of page loads isn't information about anyone. The user's decision (2026-12-20), interim, pending attorney review. **[ATTORNEY]**

Layout (`marketingMetricPoint`): index1 and blob1 the event name, blob2 `APP_ENV`, blob3 the variant (empty for `waitlist.confirmed`), double1 a count (1).

**Pricing test dashboard.** Analytics Engine SQL API queries (sampling-weighted). Visits and sign-ups started per variant over the last 30 days, with the sign-up rate:

```sql
SELECT blob3 AS variant,
  SUM(if(blob1 = 'landing.viewed', _sample_interval, 0)) AS visits,
  SUM(if(blob1 = 'waitlist.joined', _sample_interval, 0)) AS signups,
  SUM(if(blob1 = 'waitlist.joined', _sample_interval, 0)) / SUM(if(blob1 = 'landing.viewed', _sample_interval, 0)) AS signup_rate
FROM storybook_studio_production_marketing_metrics
WHERE blob1 IN ('landing.viewed', 'waitlist.joined') AND timestamp > NOW() - INTERVAL '30' DAY
GROUP BY variant ORDER BY variant
```

Visits, sign-ups started and completed per day:

```sql
SELECT toStartOfDay(timestamp) AS day, blob1 AS event, SUM(_sample_interval * double1) AS count
FROM storybook_studio_production_marketing_metrics
WHERE timestamp > NOW() - INTERVAL '30' DAY
GROUP BY day, event ORDER BY day, event
```

A confirmed sign-up can't be tied back to a variant (the confirmation link opens in another session, and nothing links the two), so completion is compared in total, not per variant. Analytics Engine keeps data points for 3 months.

## Logs

Both Workers write structured JSON logs, one object per line, through `createLogger` (`apps/web/lib/log.ts`, `workers/jobs/src/log.ts`). Every line is **scrubbed** before it is written:

- Fields whose names mean personal information, content or a credential (`email`, `pin`, `token`, `nickname`, `name`, `address`, `text`, `title`, `url`, `headers`...) become `[redacted]`.
- In every other string, emails, bearer tokens, JWTs, long opaque tokens, URLs and IP addresses are masked. UUIDs (our IDs) are kept.
- Errors are logged by class name only, never their message. Strings are cut at 200 characters.

The scrubber is a safety net. Call sites still log IDs, counts, queue names and error class names only.

| Setting (wrangler `observability`) | Web app | Jobs Worker | Why |
|---|---|---|---|
| Workers Logs | on | on | |
| Invocation logs | **off** | on | Web invocation logs record each request URL, and media URLs carry their signed token in the path. Job invocations record only the queue name or cron |
| `redact_query_string` | on | on | Query strings never reach logs |
| Workers Issues | on | on | Groups errors and failed invocations |
| Sampling | 100% | 100% | |

Workers Logs keeps logs for 7 days (Workers Paid), then deletes them.

## Alerts

Anything that needs a person is logged at **error** level with `"alert": true`. Workers Issues picks up error-level logs and uncaught exceptions.

| Event | Worker | When |
|---|---|---|
| `media.failed` | web | A media request failed (500), or signing isn't configured (503) |
| `backup.failed` | jobs | The nightly backup failed (see [backups.md](backups.md)) |
| `job.dead_lettered`, `job.rejected`, `retention.rule.failed`, `retention.deletion.overdue`, `retention.ai_gateway_logs.failed`, `queue.unknown`, `cron.unknown` | jobs | See [background-jobs.md](background-jobs.md) |

**Getting notified (one-time, by a person).** The destination is a contact detail, so it isn't in this repo. In the Cloudflare dashboard: Workers & Pages → each Worker (`storybook-studio-web-<env>`, `storybook-studio-jobs-<env>`) → Observability → Issues → add an **Issues automation** with an occurrence threshold of 1 that sends to the team's email or webhook. Do production first, then staging. An API token that manages automations needs **Workers Observability: Edit**.

## Open decisions

- **Analytics consent gate.** Events carry no identifiers or content. They are still gated on the family's `analytics` consent, the conservative choice. If counsel agrees that ID-free counts are not personal information, the gate could be dropped for more complete metrics. **[ATTORNEY]**
- **Per-family funnels.** "% of new families who finish a book" is computed from counts, not by following a family. A pseudonymous ID would make funnels exact but is a persistent identifier under COPPA; not done.

## Retention sweep metrics (SS-115)

The jobs Worker writes one data point per retention rule per night to its own Analytics Engine dataset, `storybook_studio_<env>_retention_metrics` (binding `RETENTION_METRICS`), separate from product events. Layout (`packages/observability/src/jobMetrics.ts`): index1 and blob3 the rule name, blob1 `retention.rule`, blob2 `APP_ENV`, blob4 the outcome (`completed` or `failed`); double1 deleted, double2 warned, double3 held, double4 pending. No IDs, titles or content; the rule name is the Worker's own closed set. Not consent-gated: it describes our own job across the whole database, not any family's use of the product. Queries: [retention.md](retention.md#monitoring).

## AI image output sizes (SS-202)

Image moderation takes at most 4 MB per image, and a bigger Magic Polish output is withheld. To see how close outputs come to the limit, the jobs Worker writes one data point per image the model returned to its own Analytics Engine dataset, `storybook_studio_<env>_ai_metrics` (binding `AI_METRICS`), separate from product events. Layout (`packages/observability/src/aiImageMetrics.ts`): index1 and blob1 `ai.image_output`, blob2 `APP_ENV`, blob3 the feature (`magic_polish` or `page_picture`), blob4 the size bucket (`up_to_1mb`, `1_to_2mb`, `2_to_3mb`, `3_to_4mb`, `over_4mb`), blob5 the outcome (`released` or `withheld`); double1 a count (1). Never the exact size, the image, a prompt or an ID; every dimension is a closed set. Not consent-gated: it measures our own safety pipeline across the service, not any family's use of the product. Interim, pending attorney review. **[ATTORNEY]** The job log has the same buckets as counts (`magic_polish.outputs`).

```sql
SELECT blob4 AS size, blob5 AS outcome, SUM(_sample_interval * double1) AS images
FROM storybook_studio_staging_ai_metrics
WHERE blob1 = 'ai.image_output' AND timestamp > NOW() - INTERVAL '30' DAY
GROUP BY size, outcome ORDER BY size
```

## Safety metrics: time to resolve flags (SS-110)

Product plan §9 asks for "time to resolve flags". Each time a reviewer resolves a flag (approve or block) or clears a book's review hold, the web app writes one data point to its own Analytics Engine dataset, `storybook_studio_<env>_safety_metrics` (binding `SAFETY_METRICS`), separate from product events. Layout (`packages/observability/src/reviewMetrics.ts`): index1 and blob1 `review.resolved`, blob2 `APP_ENV`, blob3 the item (`flag` or `book_hold`), blob4 the source (or the hold), blob5 the category (`none` for a hold), blob6 the decision; double1 a count (1), double2 milliseconds from the flag being raised (or the hold set) to the decision. No IDs (flag, book, family or reviewer), titles or text; every dimension is a closed set. Not consent-gated: it measures our own review process across the service (security and integrity), not any family's use of the product. Interim, pending attorney review.

Mean time to resolve by category over the last 30 days (Analytics Engine SQL API, sampling-weighted):

```sql
SELECT blob5 AS category, SUM(_sample_interval * double2) / SUM(_sample_interval) / 3600000 AS mean_hours, SUM(_sample_interval) AS resolved
FROM storybook_studio_production_safety_metrics
WHERE blob1 = 'review.resolved' AND timestamp > NOW() - INTERVAL '30' DAY
GROUP BY category ORDER BY mean_hours DESC
```

