# AI Gateway and the AI client

Set up with Jira **SS-34** (2026-12-14). Every AI provider call goes through one server-side client, `packages/ai`, and through a Cloudflare AI Gateway per environment. Nothing calls an AI provider from the browser. No provider is enabled yet: none has signed no-training terms (SS-116).

## The gateways

| | dev | staging | production |
|---|---|---|---|
| Gateway | `storybook-studio-dev` | `storybook-studio-staging` | `storybook-studio-production` |
| `AI_GATEWAY_ID` var | same as the gateway | same | same |

All three have the same settings, created through the Cloudflare API on 2026-12-14:

| Setting | Value | Why |
|---|---|---|
| Authentication | On | Only our Workers, with the `AI_GATEWAY_TOKEN` secret, can use the gateway |
| BYOK only | On | Provider keys live in the gateway. Requests can't fall back to Unified Billing |
| Multi-provider routing | Off | A model is only served by the provider we chose |
| Zero data retention routing (`zdr`) | On | Prefer zero-retention routes where the gateway offers them |
| Logs | Metadata only, at most 10,000 entries, oldest deleted first | See "Logs" below |
| Logpush | Off | No log export |
| Cache | Off (TTL 0), and every request sends `cf-aig-skip-cache: true` | Child content is never stored in a cache |
| Gateway rate limit | 300 requests a minute, sliding | A hard backstop above the per-family and per-child limits |
| Guardrails, DLP | Off | Both would send content to more processors; moderation is ours (SS-83) |

Never turn on Unified Billing, guardrails or Workers AI routing without asking: they bill, or send child content to another processor.

## Logs (interim, pending attorney review)

The interim retention schedule (SS-115) says: AI Gateway payload logging **off**, metadata kept 30 days.

- Every request sends `cf-aig-collect-log-payload: false`, so the gateway logs model, provider, status, tokens and duration, never prompts or outputs. The only custom metadata is the feature name (`cf-aig-metadata: {"feature": ...}`): no family, child, book or page IDs.
- The gateway has no time-based retention setting, only a cap on the number of entries. The cap is the minimum (10,000) with oldest deleted first. A nightly job that deletes entries older than 30 days through the logs API is a follow-up (SS-168); until then the cap bounds how long metadata stays.
- Our own logs (`ai.call.*` events in Workers Logs) carry the feature, provider, model, refusal reason or block category only.

## What one call does

`createAiClient(deps).run(request)` in `packages/ai/src/client.ts`, in order. Any failure refuses the call or withholds the output.

1. Validates the request: a known feature, the child's own input (their words or their drawing), a provider path (never a full URL).
2. Refuses if the Worker has no gateway config (`APP_ENV` local, or the secrets aren't set).
3. Refuses a provider that isn't both on the environment's `AI_ENABLED_PROVIDERS` list **and** recorded with signed terms in `packages/ai/src/providers.ts`.
4. Asks the access check (SS-82: the family's `ai_features` consent and the AI level, from D1 through the policy layer, held to the lowest level of every child on the page and in the book; it also refuses a call whose context names another family, book or child than D1 gives the page), then checks the level against the feature itself. Off allows nothing; Light allows Story Coach, word help and read-aloud; Full adds Magic Polish.
5. Checks the per-child (20 units a minute) and per-family (60 units a minute) rate limits, counted in D1 (`consumeAiQuota`, below). Magic Polish costs 5 units, read-aloud 2, the rest 1.
6. Calls the gateway with payload logging off and the cache skipped.
7. Moderates the output. If the moderator blocks it, throws or is missing, the output is held back.
8. Writes the per-book AI-use log (feature, page, model, time; no content). If that fails, the output is held back.
9. Returns the output with its label ("AI helper", kid text "A computer helped with this."; "Computer voice" for read-aloud) and provenance (feature, provider, model, time).

## What's wired today

| Piece | Status |
|---|---|
| Gateways, client, allowlist, config vars | Done (SS-34) |
| Access check (consent + AI level from D1, plus flags) | Done and wired (SS-36, SS-82): `createAiAccessCheck` over `getAiLevelForPage`, built by `createServerAiClient` ([feature flags](feature-flags.md)) |
| AI-use log table | Done (SS-82): `ai_use_log`, written by `recordAiUse` (`aiUse.record` on the page) through `d1UseRecorder`. Shown and exported on the privacy dashboard; deleted with the book, the page, the child or the family |
| Wiring | Done (SS-82): every AI endpoint gets its client from `aiClientFor(actor)` (`apps/web/lib/ai/server.ts`), which calls `createServerAiClient` (`packages/ai/src/wiring.ts`) with the data-access functions bound to the verified session |
| Moderation | Interface only. SS-83 brings the vendor; the default blocks every output |
| Rate limits | Done: `consumeAiQuota` in `@storybook-studio/db/access`, wired as the client's `AiRateLimiter` by `createServerAiClient` (`d1RateLimiter`, SS-82), so SS-77 and every later endpoint get it without wiring their own |
| `AI_GATEWAY_ACCOUNT_ID`, `AI_GATEWAY_TOKEN` secrets | Not set. Set them with `wrangler secret put <NAME> --env <env>` when the first provider is enabled |
| Providers | None enabled. Each needs signed terms (SS-116) |

## Rate limits (D1)

Per-family and per-child limits are counted in D1, in fixed one-minute windows (`ai_quota_window`: scope, subject ID, window start and units; IDs and counts only). `consumeAiQuota(ctx, { pageId, units })` is authorized as `aiQuota.consume` on the page: whoever may change the page, with VPC and the family's `ai_features` consent. Each window is one atomic upsert that adds the units only while the total stays within the limit, and if one scope is over, the other scope's units are given back. The nightly retention sweep (`ai-quota-windows` rule, `aiQuota.purgeExpired`) deletes every window that has ended, so none outlives the next sweep. Deleting a family or a child deletes their windows at once.

The Workers Rate Limiting binding was not used. Its price isn't stated in Cloudflare's docs, its window is only 10 or 60 seconds, and it counts per Cloudflare location (approximately), so it can't hold a per-child quota. `bindingRateLimiter` in `packages/ai` keeps it available as an option. The 300-a-minute limit on each gateway stays as the backstop.

`createServerAiClient` wires it (SS-82, `d1RateLimiter` in `packages/ai/src/wiring.ts`): anything but an explicit `allowed: true`, or an error, counts as over the limit.

## How an endpoint gets the client (SS-82)

```ts
const actor = await currentChild(); // or currentParent(): the verified session, never the request
const client = await aiClientFor(actor); // apps/web/lib/ai/server.ts
const out = await client.run({ context: { feature, familyId, childProfileId, bookId, pageId }, childInput, ... });
```

`aiClientFor` binds `getAiLevelForPage`, `consumeAiQuota` and `recordAiUse` to `{ db, actor }`, reads the gateway and flag settings, and passes no moderator until SS-83 (every output blocked) and no flag provider until SS-169 (every flag off). So today every call is refused or withheld, as intended.

## Enabling the first provider

1. The founder signs the vendor's terms and DPA (no training, minimal or zero retention, use with minors permitted; Legal Workplan §2.4 and §2.8, SS-116).
2. A PR records them in `vendorTerms` (`packages/ai/src/providers.ts`) with the date, and adds the provider to that environment's `AI_ENABLED_PROVIDERS` in `wrangler.jsonc`.
3. Store the provider key in the gateway (BYOK, AI Gateway → the gateway → Provider keys), per environment. Never in the repo or a Worker secret.
4. Create a gateway token (AI Gateway → Authentication), and set it with the account ID as the Worker secrets above.
