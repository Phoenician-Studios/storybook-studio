# packages/flags/CLAUDE.md

Server-side feature flags (SS-36): staged rollouts by environment and family cohort, and kill switches. The vendor is Cloudflare Flagship (SS-169; LaunchDarkly was dropped), evaluated through its Workers binding behind the `FlagProvider` interface. The root `CLAUDE.md` rules apply here in full. Details and status: [docs/feature-flags.md](../../docs/feature-flags.md).

## Layout

| Path | What |
|---|---|
| `src/flags.ts` | The closed list of flags. All booleans; off is the safe value |
| `src/context.ts` | The only flag context: kind `family`, an HMAC-SHA-256 of the family ID under `FLAG_CONTEXT_SECRET`, and the environment |
| `src/provider.ts` | `FlagProvider`, the seam to the vendor |
| `src/evaluate.ts` | `createFlagEvaluator`: on only for an exact `true` in time; everything else is off |
| `src/config.ts` | `createFlagEvaluatorFromEnv(env, provider)`: every flag off when `APP_ENV`, the secret or the provider is missing |
| `src/flagship.ts` | The Flagship adapter: `createFlagshipProvider(binding)` and `flagshipProviderFromEnv(env)` (the `FLAGS` binding, or null: every flag off). Sends only `targetingKey` (the family key) and `environment` |
| `src/fake.ts` | The in-memory provider for tests and local development. No network |
| `test/no-browser-flags.test.ts` | The guard: no browser flag SDK anywhere (Flagship's client provider, OpenFeature web SDKs, LaunchDarkly and other vendors' browser SDKs), no flag-vendor package or Flagship API call outside this package, no client component importing it |

## Rules

- **Server only.** Never import this package from a `"use client"` file or `apps/web/components/`, and never add a browser or client-side flag SDK (for example `@cloudflare/flagship/client` or `@openfeature/web-sdk`). The guard test fails otherwise. Read the binding in a Worker; never give the app a Flagship API token.
- **Never a child.** No child context, and no name, email, IP, user agent or raw family ID in a context. The per-child AI level is a parent's setting in D1, not a flag.
- **Flags only take away.** An AI flag can turn AI off; it can never raise a child's level.
- **Fail closed.** Off is the safe value of every flag. Never add a flag whose off state enables something, and never add a default that turns a flag on.
- **Nothing else to the vendor.** The Flagship context is exactly `targetingKey` and `environment`; never add an attribute. No OpenFeature hooks, events or telemetry. Targeting rules may use only those two attributes.
- **No real vendor calls in tests or CI.** Use `createInMemoryFlagProvider` or an in-memory binding. Locally, Wrangler gives the binding an empty local flag store, so every flag is off.
- Logs carry the flag key and an error class name only.

## Commands (run from the repo root)

| Task | Command |
|---|---|
| Tests (including the browser guard) | `npm test` (or `npm test --workspace packages/flags`) |
| Lint / typecheck | `npm run lint` / `npm run typecheck` |
