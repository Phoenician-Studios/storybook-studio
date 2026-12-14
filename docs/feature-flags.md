# Feature flags

Set up with Jira **SS-36** (2026-12-14). Flags give us staged rollouts, by environment and by family cohort, and kill switches. We evaluate them **only on the server**, and they **fail closed**: if anything goes wrong, a flag is off. The vendor is **LaunchDarkly** (user decision). It sits behind one small interface, so the rest of the product never talks to LaunchDarkly directly.

## The per-child AI level is not a flag

The AI level (Off / Light / Full) is a parent's setting about a child. It stays in D1 (`child_profile.ai_level`) and is read through the data-access and policy layers. It never goes to LaunchDarkly, and nothing else about a child does either.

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

To add a flag, put it in `flagDefinitions` with tests, then create it in every LaunchDarkly environment with **off** as its off-variation and default rule.

## What LaunchDarkly sees

- **Contexts.** One kind only: `family`, with `key` set to an HMAC-SHA-256 of the family ID under the `FLAG_CONTEXT_SECRET` Worker secret (base64url), plus an `environment` attribute. Percentage rollouts bucket on that key, so a family always lands in the same cohort. LaunchDarkly can't recover the family ID from it. There are no child contexts, names, emails, IPs or user agents.
- **Events.** Off (`sendEvents: false`). Percentage rollouts are hashed inside the SDK and don't need events. Guarded rollouts and experiments do need them, so we don't use those.
- **Browser.** Nothing. `packages/flags/test/no-browser-flags.test.ts` fails if any workspace depends on a LaunchDarkly browser or client SDK, if anything outside `packages/flags` uses a LaunchDarkly package or host, if a client component imports `@storybook-studio/flags`, or if a `NEXT_PUBLIC_` variable mentions flags.

Interim, pending attorney review: LaunchDarkly receives no child information. It gets an opaque, keyed hash of a family ID and the environment name, and with events off it gets nothing back from our Workers at all. Because no personal information about a child reaches it, it isn't a disclosure of children's information under COPPA §312.2, and it needs no consent toggle. It is a service provider to us (like hosting). When the adapter lands (SS-169), it gets an `integral` row in `packages/policy/src/disclosures.ts` saying so, and a line in the direct notice if the notice lists that kind of provider. This follows the interim legal positions page in Confluence.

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

## Status: adapter pending (SS-169)

| Piece | Status |
|---|---|
| `FlagProvider` interface, family keyer, evaluator, in-memory fake, browser guard | Done (SS-36) |
| AI access check (D1 level + flags) | Done (SS-36) and wired with the parent screen (SS-82) |
| LaunchDarkly adapter | **Not built.** The supported Workers SDK, `@launchdarkly/cloudflare-server-sdk`, reads flags from Workers KV that LaunchDarkly's Cloudflare integration fills. LaunchDarkly's docs say that integration is only on "select plans" (contact Sales), which appears to mean a paid plan. The Node server SDK isn't viable on Workers: it needs long-lived connections, and each isolate would count as a service connection. We enable nothing paid without the founder's decision. SS-169 tracks it. Syncing flag data into KV ourselves was rejected: LaunchDarkly doesn't document it, so it carries a terms risk |
| LaunchDarkly project, environments, flags | Not created |
| `FLAG_CONTEXT_SECRET`, `LAUNCHDARKLY_SDK_KEY` secrets | Not set. Use `wrangler secret put <NAME> --env <env>`. Locally, the placeholders are in `apps/web/.dev.vars.example` |

The LaunchDarkly dependency (`@launchdarkly/cloudflare-server-sdk`, in `packages/flags` only) and LaunchDarkly's `integral` row in `packages/policy/src/disclosures.ts` both get added with the adapter in SS-169, not before.

Until the adapter lands, no Worker has a flag provider, so every flag is off and every AI helper with it. That changes nothing in practice, because no AI vendor is enabled yet either (SS-116).

## Retention

No new stored data. Flags store nothing in D1. The AI level is the existing `child_profile.ai_level` column, deleted with the child's profile. LaunchDarkly holds only our flag configuration; with events off, it stores no contexts from us.
