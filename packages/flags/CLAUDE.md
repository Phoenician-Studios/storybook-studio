# packages/flags/CLAUDE.md

Server-side feature flags (SS-36): staged rollouts by environment and family cohort, and kill switches. The vendor is LaunchDarkly, behind the `FlagProvider` interface. The root `CLAUDE.md` rules apply here in full. Details and status: [docs/feature-flags.md](../../docs/feature-flags.md).

## Layout

| Path | What |
|---|---|
| `src/flags.ts` | The closed list of flags. All booleans; off is the safe value |
| `src/context.ts` | The only flag context: kind `family`, an HMAC-SHA-256 of the family ID under `FLAG_CONTEXT_SECRET`, and the environment |
| `src/provider.ts` | `FlagProvider`, the seam to the vendor |
| `src/evaluate.ts` | `createFlagEvaluator`: on only for an exact `true` in time; everything else is off |
| `src/config.ts` | `createFlagEvaluatorFromEnv(env, provider)`: every flag off when `APP_ENV`, the secret or the provider is missing |
| `src/fake.ts` | The in-memory provider for tests and local development. No network |
| `test/no-browser-flags.test.ts` | The guard: no LaunchDarkly browser SDK anywhere, no LaunchDarkly package or host outside this package, no client component importing it |

## Rules

- **Server only.** Never import this package from a `"use client"` file or `apps/web/components/`, and never add a LaunchDarkly browser or client-side SDK. The guard test fails otherwise.
- **Never a child.** No child context, and no name, email, IP, user agent or raw family ID in a context. The per-child AI level is a parent's setting in D1, not a flag.
- **Flags only take away.** An AI flag can turn AI off; it can never raise a child's level.
- **Fail closed.** Off is the safe value of every flag. Never add a flag whose off state enables something, and never add a default that turns a flag on.
- **Events off.** No analytics or events to the vendor. Guarded rollouts and experiments need events, so don't use them.
- **No real vendor calls in tests or CI.** Use `createInMemoryFlagProvider`.
- Logs carry the flag key and an error class name only.

## Commands (run from the repo root)

| Task | Command |
|---|---|
| Tests (including the browser guard) | `npm test` (or `npm test --workspace packages/flags`) |
| Lint / typecheck | `npm run lint` / `npm run typecheck` |
