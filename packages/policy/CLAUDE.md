# packages/policy/CLAUDE.md

The shared authorization layer: `can(actor, action, resource)`. D1 has no row-level security, so this package is where family and child isolation is decided (product plan §7). The root `CLAUDE.md` rules apply here in full.

## Layout

| Path | What |
|---|---|
| `src/actors.ts` | Who is asking: `parent`, `child`, `admin`. A co-author is a parent acting on another family's book they were invited to |
| `src/resources.ts` | What is acted on, with the attributes rules need (family and its current consents, book contributors, page credits...) |
| `src/actions.ts` | Every action and the resource type it takes (`ActionResourceMap`) |
| `src/relation.ts` | How an actor relates to a resource: `familyParent`, `familyChild`, `coAuthor`, `staff`, `outsider` |
| `src/rules.ts` | One rule per action. Deny by default |
| `src/can.ts` | `decide` (with the deny reason) and `can` (boolean). Applies the consent checks every action gets |
| `eslint-boundary.mjs` | ESLint settings (`@storybook-studio/policy/eslint`) that stop app code importing D1, R2 bindings or Drizzle |
| `test/*.authz.test.ts` | The authorization matrix and rule tests |

## Rules for this package

- **Pure functions only.** No I/O, no D1, no clock, no globals. Data-access modules in `packages/db/src/access` load resource attributes from D1 and call `decide`; `authorize()` there logs denials to `audit_log`.
- **Deny by default.** A rule allows only the relations it names. Unknown actions are denied.
- **The actor comes from a verified session**, never from client input. Consent is read from the *resource's* family, because it is that family's child data.
- **Every new action** goes in `ActionResourceMap`, `actionList`, `rules` and the test `samples` (the compiler enforces all four), with at least one allowed and one denied case in `test/matrix.authz.test.ts`. The cross-family sweep then covers it automatically. A test fails if an action has no allowed or no denied case.
- **Every new data-access function** in `packages/db` gets allowed, denied and cross-family tests in `packages/db/test/access/`, against the local D1.
- Children never buy, share, publish, invite or message. The grown-up PIN (`grownUpPinVerified`) gates approving, sharing, publishing, inviting, printing and deleting the family. Keep it that way unless the plans change.
- Deny reasons are for logs and tests. Boundaries return a generic 404/403 and never say why.
- Any workspace that serves requests (apps/web now, `workers/*` later) spreads `dataAccessBoundary` into its ESLint config.

## Commands (run from the repo root)

| Task | Command |
|---|---|
| All tests | `npm test` |
| Authorization tests only (policy + data access) | `npm run test:authz` |
| Lint / typecheck | `npm run lint` / `npm run typecheck` |
