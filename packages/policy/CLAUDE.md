# packages/policy/CLAUDE.md

The shared authorization layer: `can(actor, action, resource)`. D1 has no row-level security, so this package is where family and child isolation is decided (product plan §7). The root `CLAUDE.md` rules apply here in full.

## Layout

| Path | What |
|---|---|
| `src/actors.ts` | Who is asking: `parent`, `child`, `admin`, `system` (a background job: the backup, SS-35, the retention sweep, SS-66, the print renderer, SS-97, or the AI job runner, SS-83), `visitor` (someone holding a share link, SS-103). A co-author is a parent acting on another family's book they were invited to |
| `src/resources.ts` | What is acted on, with the attributes rules need (family and its current consents, book contributors, page credits...) |
| `src/actions.ts` | Every action and the resource type it takes (`ActionResourceMap`) |
| `src/relation.ts` | How an actor relates to a resource: `familyParent`, `familyChild`, `coAuthor`, `staff`, `system`, `linkHolder` (a visitor on their own link's shared copy), `outsider` |
| `src/rules.ts` | One rule per action. Deny by default |
| `src/disclosures.ts` | The integral/separate-consent table (SS-62): one row per disclosure; each `separate` row is a parent toggle and gates its `actions` in `decide`. See [docs/consent.md](../../docs/consent.md) |
| `src/retention.ts` | The written retention schedule for children's information (§312.10), shown in the direct notice (SS-163) and on `/privacy` (SS-115); `retentionPeriods` and `minimumWarningDays`, which the retention jobs read (SS-115); the withdrawal grace period and reminder days (SS-66); and, per row no job enforces, the reason (`notEnforcedByJob`); and `parentRecordSchedule` (SS-180), parents' own records outside our database (their Plunk contacts), not in the direct notice. Interim, pending attorney review |
| `src/staffRetention.ts` | Staff sign-in (SS-171): `staffAuthPeriods` (session, challenge, link, lockout, audit and staff view trail periods) and the internal `staffRetentionSchedule`, enforced by the nightly sweep. Not part of the parent notice. Interim, pending attorney review |
| `src/waitlist.ts` | The parent-only waitlist (SS-45): `waitlistPeriods` (24-hour link, 7 days unconfirmed, 24 months confirmed, the email and sign-up limits) and `waitlistRetentionSchedule`, shown on `/privacy#waitlist` and enforced by the nightly sweep. Parents' addresses only; not part of the direct notice. Interim, pending attorney review |
| `src/legalHold.ts` | Legal holds (SS-167): the closed reason codes and clear reasons, each code's default and minimum expiry and which clear reasons end it early, the 2-year maximum and the 3-year record period. Interim, pending attorney review. See [docs/legal-hold.md](../../docs/legal-hold.md) |
| `src/can.ts` | `decide` (with the deny reason) and `can` (boolean). Applies the consent checks every action gets, the VPC gate on `childDataActions` for every actor (SS-61), confines each system job to its `systemJobActions`, and keeps a staff view (SS-190) to `staffViewActions` |
| `eslint-boundary.mjs` | ESLint settings (`@storybook-studio/policy/eslint`) that stop app code importing D1, R2 bindings or Drizzle |
| `test/exhaustive.authz.test.ts` | The exhaustive matrix: the pinned decision for every action × subject (`test/subjects.ts`: each actor in each situation, cross-family attempts included) |
| `test/matrix.authz.test.ts`, `test/rules.authz.test.ts` | Hand-picked cases with reasons, the cross-family sweeps and rule tests |
| `test/fixtures.ts` | Synthetic actors and resources, and `samples` (one resource per action) |
| `scripts/check-authz-coverage.mjs` | The coverage check CI runs: every route in `apps/*`, every Worker entry point in `workers/*` (main module and `src/handlers/`) and every data-access function needs an authorization test |

## Rules for this package

- **Pure functions only.** No I/O, no D1, no clock, no globals. Data-access modules in `packages/db/src/access` load resource attributes from D1 and call `decide`; `authorize()` there logs denials to `audit_log`.
- **Deny by default.** A rule allows only the relations it names. Unknown actions are denied.
- **The actor comes from a verified session**, never from client input. A `system` actor comes only from a Worker's own cron trigger, and is denied every action outside its job's `systemJobActions` before any rule runs. Consent is read from the *resource's* family, because it is that family's child data.
- **Every new action** goes in `ActionResourceMap`, `actionList`, `rules`, the test `samples` and a row of the exhaustive matrix (the compiler enforces all five), with at least one allowed and one denied case in `test/matrix.authz.test.ts`. The cross-family sweep then covers it automatically. A test fails if an action has no allowed or no denied case.
- **A rule change shows up as failing cells** in `test/exhaustive.authz.test.ts`. Update only the cells you meant to change and say why in the PR. Never regenerate the table wholesale from the current rules: that would pin a bug.
- **A new subject** (an actor or situation the matrix doesn't have yet, for example a school teacher) goes in `test/subjects.ts`, which adds a column to every row.
- **Every new data-access function** in `packages/db` gets allowed, denied and cross-family tests in `packages/db/test/access/`, against the local D1.
- **A new action that collects, changes or passes on child data** goes in `childDataActions` (`src/can.ts`), so it needs verifiable parental consent for every actor, the family's parent included.
- **Staff view (SS-190).** A parent or child actor with a `staffView` mark is a staff member viewing the app as that person. It is denied `view_only` for every action outside `staffViewActions` (reads only) before any rule runs, and decided as the person, with `grownUpPinVerified` false, inside it. Add an action to `staffViewActions` only if it changes nothing, calls no AI and hands out no file. See [docs/staff-view.md](../../docs/staff-view.md)
- **Visitors (SS-103).** Someone holding a family share link is a `visitor` actor, built only by `openShareLink` (packages/db) once the link's secret matched a stored hash. It is denied `visitor_not_allowed` for every action outside `visitorActions` (`book.viewShared` only) before any rule runs. See [docs/share-links.md](../../docs/share-links.md)
- Children never buy, share, publish, invite or message. The grown-up PIN (`grownUpPinVerified`, SS-65) gates approving, sharing, publishing, inviting, printing, deleting the family or a child's profile (`childProfile.delete`, SS-66), downloading the children's data (`childData.export`, SS-66) or a book's PDF (`book.downloadPdf`, SS-104), changing consent (`consent.record`, `consent.grantSeparate`) and changing a child's AI level (`childProfile.setAiLevel`). Keep it that way unless the plans change. The session layer sets `grownUpPinVerified` (see `packages/db/src/access/grownUpPin.ts`).
- **Contributor roles (SS-87).** A family child changes a page's words only as the book's writer or editor (`page.write`) and its picture, AI versions included, only as its illustrator or editor (`page.illustrate`, `aiVersion.save`/`choose`/`keepOriginal`); several roles add up, and a child with none is denied `role_not_allowed`. The family's parent and invited co-authors on their own pages aren't limited by role. Roles come from `BookResource.childRoles`, loaded from the book's `contributor` rows. Layout stays `page.update`.
- Deny reasons are for logs and tests. Boundaries return a generic 404/403 and never say why.
- **CI gate.** The `Authorization tests` job in `.github/workflows/ci.yml` is a required status check on `main`. Since SS-197 it is a gate: the workspace half of `npm run test:authz` runs split across the `Authorization tests (n/3)` shard jobs (`scripts/run-test-shard.mjs`), and the gate fails unless every shard passed, then runs the coverage check. Keep the gate's name stable; the repository ruleset matches it. The periodic review is in `docs/access-review.md`.
- Any workspace that serves requests (apps/web now, `workers/*` later) spreads `dataAccessBoundary` into its ESLint config.

## Commands (run from the repo root)

| Task | Command |
|---|---|
| All tests | `npm test` |
| Authorization tests only (policy, data access, routes, coverage check) | `npm run test:authz` |
| Coverage check only | `npm run check:authz-coverage` |
| Lint / typecheck | `npm run lint` / `npm run typecheck` |
