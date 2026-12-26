# Feature flags

Set up with Jira **SS-36** (2026-12-14). Flags give us staged rollouts, by environment and by family cohort, and kill switches. We evaluate them **only on the server**, and they **fail closed**: if anything goes wrong, a flag is off. The vendor is **Cloudflare Flagship** (owner decision, SS-169, 2026-12-16), evaluated through its native Workers binding. It sits behind one small interface (`FlagProvider`), so the rest of the product never talks to Flagship directly.

LaunchDarkly was the first choice (SS-36) and is **dropped**: its only supported Workers route, `@launchdarkly/cloudflare-server-sdk`, reads flags that LaunchDarkly's Cloudflare integration writes into Workers KV, and that integration is only on select paid plans, not the free Developer plan the owner chose. The Node server SDK doesn't work on Workers, and syncing KV ourselves carried a terms risk (SS-169).

## The per-child AI level is not a flag

The AI level (Off / Light / Full) is a parent's setting about a child. It stays in D1 (`child_profile.ai_level`) and is read through the data-access and policy layers. It never goes to Flagship, and nothing else about a child does either.

Flags can only take AI away. They can never raise a child above the level the parent chose.

| Piece | Where | What it does |
|---|---|---|
| `getAiLevelForPage(ctx, { pageId })` | `packages/db/src/access/aiAccess.ts` | Authorized as `aiAccess.read` on the page: whoever may change the page, with VPC and the family's `ai_features` consent. Returns the **lowest** level of the acting child, every child credited on the page and every child contributor on the book (SS-82), and the scope D1 gives the page (family, book, acting child). Returns Full only in a book with no child in it. A missing child profile or an unknown value counts as Off |
| `createAiAccessCheck({ readAiLevel, flags })` | `packages/ai/src/access.ts` | The `AiAccessCheck` every AI endpoint uses. Allows only when the D1 scope matches the call's context, the D1 level isn't Off **and** the `ai-helpers` kill switch **and** the feature's own flag are on. It returns the D1 level unchanged. Any failure (a denial, a throw, an unknown level, a scope mismatch, no flags) refuses the call |

SS-82 wired it: `createServerAiClient` (`packages/ai/src/wiring.ts`) builds the access check over `getAiLevelForPage`, and `aiClientFor(actor)` (`apps/web/lib/ai/server.ts`) is the one way an endpoint gets the client. Parents set the level on `/family/children` behind the grown-up PIN.

## The flags

The closed list is in `packages/flags/src/flags.ts`. Every flag is a boolean, and off is the safe value.

| Key | Kind | Off means |
|---|---|---|
| `ai-helpers` | Kill switch | No AI helper runs for anyone, whatever their level |
| `ai-story-coach` | Rollout | No Story Coach |
| `ai-word-helper` | Rollout | No word helper |
| `ai-read-aloud` | Rollout | No read-aloud |
| `ai-magic-polish` | Rollout | No Magic Polish (the child's drawing is untouched) |
| `ai-parent-writing-help` | Rollout | No parent-mode writing help (SS-80) |
| `ai-page-ideas` | Rollout | No new AI page ideas in the planner (SS-234); ideas already in use stay |
| `ai-storylines` | Rollout | No new AI storylines in the planner (SS-239); cards already picked stay |
| `ai-page-picture` | Rollout | No new AI page pictures (SS-237); pictures already in a book stay |
| `ai-page-draft` | Rollout | No new AI page drafts (SS-235) or whole-story drafts (SS-238) for parents of parent-written books; words already added stay |
| `image-moderation` | Rollout | No image is sent to the moderation vendor (SS-107); uploads and AI images stay hidden, since they can't pass moderation. Not an AI helper: `ai-helpers` doesn't touch it, and it runs whatever the child's AI level |
| `voice-to-text` | Rollout | The mic ("Say my words") is hidden and the speech endpoint sends no audio anywhere (SS-72); typing always works. Not an AI helper (user decision 2026-12-19): `ai-helpers` and the child's AI level don't apply. Also off while Azure AI Speech isn't signed and enabled ([voice-typing.md](voice-typing.md)) |
| `family-share-links` | Rollout | Private family share links are hidden, no link can be made and no existing link opens (SS-103); a parent can still end links by turning the consent off. Keep it off for real families until counsel answers Q3 ([share-links.md](share-links.md)). Not an AI helper. On in staging only (synthetic data), off everywhere else |
| `paper-drawing-upload` | Rollout | "Photo of paper" is hidden and new uploads of paper drawings are refused (SS-74); drawings already uploaded stay. Must stay off until upload-time hash matching (SS-108) is live (interim legal positions). Also off wherever the Cloudflare Images binding (`IMAGES`) isn't bound. Not an AI helper |

To add a flag, put it in `flagDefinitions` with tests, then create it in each environment's Flagship app as a boolean flag whose default variation is **off** (`false`), with no rule that serves `true` until you mean to roll it out (see "Managing the flags" below).

## What Flagship sees

- **Context.** Exactly two attributes: `targetingKey`, an HMAC-SHA-256 of the family ID under the `FLAG_CONTEXT_SECRET` Worker secret (base64url), and `environment`, the `APP_ENV` name (`packages/flags/src/flagship.ts`). Flagship's percentage rollouts bucket on `targetingKey` by default, with consistent hashing, so a family always lands in the same cohort. Flagship can't recover the family ID from the key. There are no child contexts, names, emails, IPs, user agents or raw IDs. Targeting rules may only use `targetingKey` (for a named cohort of family keys) and `environment`.
- **Events.** None. The binding has no event, telemetry or hook API, and we use no OpenFeature hooks, so our Workers send Flagship nothing beyond the evaluation call. Flagship has no experiments or guarded rollouts to turn off. Cloudflare's own dashboard analytics may count evaluations made through the binding. What it stores is the context above at most: an opaque key and the environment name.
- **No token.** The binding authenticates by itself, so there's no Flagship API token in any Worker. A Flagship API token is used only by whoever manages the flags (Wrangler, with `flagship:read` and `flagship:write`), never by the app.
- **Browser.** Nothing. `packages/flags/test/no-browser-flags.test.ts` fails if any workspace depends on, or imports, a browser flag SDK (Flagship's client provider `@cloudflare/flagship/client`, the OpenFeature web and framework SDKs, LaunchDarkly's browser SDKs, other vendors' browser SDKs). It also fails if anything outside `packages/flags` uses a flag-vendor package (`@cloudflare/flagship`, `@openfeature/*`, LaunchDarkly and others) or calls the Flagship API, if a client component imports `@storybook-studio/flags`, or if a `NEXT_PUBLIC_` variable mentions flags. The adapter types the binding itself, so no workspace needs a Flagship package at all.

Interim, pending attorney review: Flagship receives no child information. It gets an opaque, keyed hash of a family ID and the environment name, and nothing else. Because no personal information about a child reaches it, it isn't a disclosure of children's information under COPPA §312.2, and it needs no consent toggle. Cloudflare is already our host, and Flagship acts as a service provider to us, like the hosting row. It has an `integral` row in `packages/policy/src/disclosures.ts` (`feature_flags`), and the direct notice lists it among the recipients that provide the service (`direct-notice-2026-12-interim-12`). This follows the interim legal positions page in Confluence, and the email provider (Plunk, SS-170), which also gets no child information and has its own row.

## Failing closed

`createFlagEvaluator` (`packages/flags/src/evaluate.ts`) returns `true` only when the provider answers exactly `true` within 500 ms. Each of these gives off:

- no provider
- no or short `FLAG_CONTEXT_SECRET`
- an unknown `APP_ENV`
- an unknown flag
- a bad family ID
- a provider error
- a non-boolean answer
- a timeout

Logs carry the flag key and an error class name only, never the family ID or its flag key.

## Wiring

| Worker | Where | How |
|---|---|---|
| Web app | `apps/web/lib/ai/server.ts`, through `lib/bindings.ts` (`flagSettings`) | `createFlagEvaluatorFromEnv(flagSettings, flagshipProviderFromEnv(flagSettings))` for every AI client |
| Jobs Worker | `workers/jobs/src/flags.ts` | `flagsFor(env)`, the same call. The Magic Polish job (SS-83) (and page pictures, SS-237) reads `ai-helpers`, `ai-magic-polish`, `ai-page-picture` and `image-moderation` through it |

`flagshipProviderFromEnv(env)` reads the `FLAGS` binding. It returns null, so every flag is off, when the Worker has no binding or it isn't a Flagship binding, and it builds one provider per binding (once per isolate).

The binding works through OpenNext: the web app reads it with `getCloudflareContext()` like any other binding. In `npm run dev` (Next.js on Node, Wrangler's platform proxy), `wrangler dev` and the Vitest integration, Flagship bindings use a **local flag store** by default (Wrangler 4.135 or later; we use 4.173). The store starts empty, so every flag gives the default we pass, off, and nothing calls the real Flagship. `wrangler deploy --dry-run` accepts the binding without an account, so `npm run check:worker` runs with the bindings in place. Tests use in-memory fakes (`createInMemoryFlagProvider`, or a fake binding), never Flagship.

## Status: wired, every flag off (SS-169)

| Piece | Status |
|---|---|
| `FlagProvider` interface, family keyer, evaluator, in-memory fake, browser guard | Done (SS-36; guard widened to every flag vendor in SS-169) |
| AI access check (D1 level + flags) | Done (SS-36) and wired with the parent screen (SS-82) |
| Flagship adapter (`createFlagshipProvider`, `flagshipProviderFromEnv`) | Done (SS-169), wired into the web app and the jobs Worker |
| Flagship apps | Created by the coordinator with the owner's approval (2026-12-16): `storybook-studio-dev`, `storybook-studio-staging` and `storybook-studio-production`. Each holds the five flags in `flags.ts` as booleans (`off: false`, `on: true`), with default `off`, no rules and the flag disabled, so every flag is off |
| `FLAGS` bindings | In every environment of `apps/web/wrangler.jsonc` and `workers/jobs/wrangler.jsonc`, one app per environment. The top-level (local) config names the dev app, but locally the binding uses the empty local flag store |
| `FLAG_CONTEXT_SECRET` secret | **Set in all three environments.** Staging on 2026-12-16; dev and production on 2026-12-17, right after the Deploy workflow first ran for them. In each environment the web Worker and the jobs Worker (`storybook-studio-web-<env>` and `storybook-studio-jobs-<env>`) share one random value (32 bytes, base64), and the value differs between environments. To rotate it, set a new value on both Workers of that environment: through the Cloudflare API, or `npx wrangler secret put FLAG_CONTEXT_SECRET --env <env>` from `apps/web` and from `workers/jobs` (`openssl rand -base64 32`). Rotating it moves every family to a new `targetingKey`, so percentage rollouts reshuffle. A Worker without it is safe: `createFlagEvaluatorFromEnv` logs `flags.not_configured`, turns every flag off and never calls Flagship (tested in `packages/flags/test/flagship.test.ts` and `workers/jobs/test/flags.test.ts`), and nothing in CI or the deploy requires it (SS-181). Locally, the placeholder is in `apps/web/.dev.vars.example` |
| Pricing | **Still not published** (rechecked 2026-12-20, SS-182). Flagship is still in public beta (since 2026-05-26): the Flagship changelog has no GA post (its latest entry is 2026-10-23), and the Flagship docs have a limits page but no pricing page and say nothing about plan requirements. Cloudflare's developer platform plans page (www.cloudflare.com/plans/developer-platform/) doesn't list Flagship. Sources: Cloudflare docs, searched through the Cloudflare connector's `docs` tool, and www.cloudflare.com; developers.cloudflare.com itself isn't reachable from agent sessions, so the docs were read only through the connector. The API still works on our account with no subscription. Open item: recheck when Flagship goes GA or a price is published, and raise it with the owner if it needs a paid plan (SS-182) |

Even with the bindings and the secret in place in every environment, every flag is off: each flag is disabled in Flagship with default `off`. No AI vendor is enabled yet either (SS-116). Turning a flag on is the owner's call.

### Managing the flags

Use only the project's Cloudflare account, and pass it explicitly (`CLOUDFLARE_ACCOUNT_ID`). Wrangler needs Flagship read and write.

- **New flag:** add it to `flags.ts` with tests, then create it in each environment's app as a boolean with default off: `npx wrangler flagship flags create <APP_ID> <key> -V on=true -V off=false --default off --disabled --description "<description from flags.ts>"`.
- **Roll out:** enable the `ai-helpers` kill switch, then a feature flag. Use a rule on `environment`, or a percentage rollout bucketed on `targetingKey` (the dashboard's rollout attribute, or `wrangler flagship flags rollout <APP_ID> <flag> --to on --percentage 10 --by targetingKey`). Never target on any other attribute.
- **Kill switch:** `npx wrangler flagship flags disable <APP_ID> ai-helpers`. Changes reach every location within about 30 seconds.

## Retention

No new stored data. Flags store nothing in D1. The AI level is the existing `child_profile.ai_level` column, deleted with the child's profile. Flagship holds our flag configuration and its change history (up to 200 entries per flag). Its evaluation analytics hold at most the opaque family key and the environment name, which aren't child information.
