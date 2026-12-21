# packages/observability/CLAUDE.md

First-party product analytics (Workers Analytics Engine) and structured logs that scrub personal information (SS-35). The root `CLAUDE.md` rules apply here in full. Operations: [docs/observability.md](../../docs/observability.md).

## Layout

| Path | What |
|---|---|
| `src/analytics.ts` | The closed list of product events (strict zod), the data point layout, and `recordProductEvent` (consent-gated, never throws) |
| `src/jobMetrics.ts` | The retention sweep's per-rule counts (SS-115), its own dataset, not consent-gated |
| `src/reviewMetrics.ts` | Time to resolve flags (SS-110, product plan §9): closed-set dimensions and a duration, its own dataset (`SAFETY_METRICS`), not consent-gated |
| `src/aiImageMetrics.ts` | Size buckets of the image model's outputs (SS-202): feature, bucket and released or withheld, its own dataset (`AI_METRICS`), not consent-gated |
| `src/marketingMetrics.ts` | Landing page and waitlist counts (SS-48): event name and a closed-set pricing variant, its own dataset (`MARKETING_METRICS`), not consent-gated (a visitor has no family) |
| `src/scrub.ts` | `scrubFields`: redacts sensitive keys and masks emails, tokens, URLs and IPs in values; `errorName` |
| `src/log.ts` | `createLogger`: one scrubbed JSON line per event, at the right console level |

## Rules

- **Server side only.** Nothing here runs in a browser. No third-party analytics, pixels or SDKs, ever.
- **No identifiers in analytics.** Events hold their name, `APP_ENV` and closed-set dimensions only: no IDs (hashed or not), IPs, user agents, URLs, free text or child content. The schemas are strict; keep them that way.
- **Consent first.** `recordProductEvent` writes only when the event's family has granted `analytics`. Pass the resource family's consents, as the policy does.
- **A new event** needs a metric it serves, a row in docs/observability.md and tests (allowed, rejected extra fields, no consent).
- **Scrubbing is a safety net, not permission.** Log IDs, counts and error class names only. If you add a field name that holds personal data, add its word to `sensitiveWords` with a test.
- **Analytics never breaks a request.** Failures are logged as warnings by class name.

## Commands (run from the repo root)

| Task | Command |
|---|---|
| Tests | `npm test` (or `npm test --workspace packages/observability`) |
| Lint / typecheck | `npm run lint` / `npm run typecheck` |
