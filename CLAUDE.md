# CLAUDE.md

Shared instructions for everyone working on this repo, people and Claude Code sessions alike.

## The product

Storybook Studio (working name) is a web app where children aged 5–12, their parents, or both together write and illustrate their own storybook. They get a digital flipbook and a printed book shipped home. AI helps with the child's own work and never replaces it. The customer is the parent; the users include young children, so COPPA applies in full.

Source of truth, read before any large change:
- [docs/product-plan.md](docs/product-plan.md): roles, creation journey, AI principles, architecture, data model, roadmap.
- The legal workplan (the "Storybook Studio – Legal Workplan" page in Confluence, not in this repo): COPPA, state law, AI, IP, safety and commerce requirements. Ask the user if you can't reach it.
- The UI mockups (a private claude.ai artifact, not in this repo): each Phase 1 epic with screens has a **Design reference** section in Jira that links them and names the boards for that epic. They show intent; where they disagree with the plans, the plans win, and you raise it. Parent, account, marketing and staff screens use the grown-up skin in [docs/skins.md](docs/skins.md) (SS-185); the mockups show it since SS-193, and where an older board still shows the kid styling on one of those screens, docs/skins.md wins.

If code and the plans disagree, stop and raise it. Don't quietly pick one.

## Non-negotiable rules

These come from the plans. A PR that breaks one of them doesn't merge.

**Consent and child data**
- No child profile, upload, AI call, recording or cookie before verifiable parental consent is recorded. Check consent on the server, not only in the UI.
- Exception (owner decision 2026-12-23, SS-215): staging, like local development, may record consent from a test checkbox (`local_test`) that proves nothing, with made-up children only, until the real check lands (SS-164). Never in production.
- Non-integral third-party disclosures (for example narration, gallery, invited co-authors, analytics) each need their own consent toggle. Don't bundle them.
- Child profiles hold only nickname, age band, avatar and PIN. No email, password, real surname, school, photo or location. Addresses belong to the parent account.
- No face recognition anywhere. Character Keeper works from drawings, not faces. Author photos never appear in public copies.

**Authorization**
- D1 has no row-level security. Every read and write goes through the shared policy layer (`can(actor, action, resource)`).
- Never query D1 directly from a route handler, server action, Durable Object or queue consumer. Use the data-access modules that call the policy layer.
- Every new resource or action gets authorization tests (allowed and denied cases, cross-family access). CI blocks merges when they fail.

**Tracking**
- No third-party analytics, pixels, attribution or ad SDKs on child-facing screens. First-party analytics only (Workers Analytics Engine).
- No engagement nudges, social metrics, likes or comments on child surfaces.
- The Content Security Policy, the static check and the E2E network audit enforce this on child routes ([docs/network-audit.md](docs/network-audit.md)). Don't loosen the child-route CSP; an approved integral vendor needs a terms check first.

**AI**
- Every AI call starts from the child's own input (a drawing, a sentence, an idea). No "generate a book from a prompt".
- Story Coach only asks questions. No persona, no memory across sessions, no open chat.
- Magic Polish opens with "Keep my drawing" selected and always keeps the original. AI versions are offered, never pre-selected.
- Label all AI output in the UI. Log AI use per book (feature, page, model, time).
- Enforce the per-child AI level (Off / Light / Full) on the server, for every AI endpoint.
- Only use vendors whose terms rule out training on our data and keep retention minimal. Route all AI calls through AI Gateway. Moderate all AI output.
- Exception (owner decision 2026-12-20, SS-199): dev and staging may call unsigned vendors in demo mode (`AI_DEMO_PROVIDERS`), with synthetic data and test accounts only. Production never calls an unsigned vendor.
- Adding a new AI vendor or feature needs a terms check first; see sections 2.4 and 2.8 of the Legal Workplan in Confluence.

**Credits and approvals**
- Book credits are generated from page credits. Parents can't edit them; to change a credit, reassign the page.
- Publishing, sharing and printing need the parent approval gate, unlocked with the grown-up PIN (not the account password).
- Only the parent is ever charged. Children can't buy, share publicly or message anyone.

**Retention and deletion**
- Retention and deletion jobs are product features with tests and monitoring, not chores. Automated deletion must work at launch.
- Indefinite retention is not allowed. Raw uploads are deleted after processing; narration is deleted with the book.

**Test data**
- Never use real children's names, photos, voices or drawings in tests, fixtures, seeds, demos or screenshots. Use synthetic data only.

**Secrets**
- Never commit secrets. Use `wrangler secret` for deployed environments and `.dev.vars` (gitignored) locally. Commit only a `.dev.vars.example` with placeholder values.
- This repo is public: no personal information, internal URLs, financials or customer data in code, comments, issues or PRs.

## Tools and connectors

Internal identifiers (Atlassian site, Jira and Confluence page IDs, the Claude Code environment) are kept out of this public repo. They are on the Confluence page **"Storybook Studio – Agent tools & connectors"**, under the Storybook Studio hub page. Read it at the start of a session.

- Connectors (Atlassian, Cloudflare, later Stripe) belong to the claude.ai account, not the repo. A session sees only the connectors that were connected when it started.
- GitHub: use the `gh` CLI with REST (`gh api`). GraphQL is blocked in cloud sessions, so `gh pr view`, `gh pr comment` and similar fail.
- Credentials (for example the Cloudflare API token) go in the cloud environment's network secrets. Never put them in chat, commits, PRs, Jira or Confluence.
- If a connector or credential you need is missing, stop and tell the user what's missing. Don't mock the service or invent data.

## Stack (decided)

| Area | Choice |
|---|---|
| Web app | Next.js App Router, TypeScript, Tailwind, on Cloudflare Workers via OpenNext (or vinext) |
| Database | D1 (SQLite) with Drizzle ORM and migrations |
| Files | R2: drawings, uploads, audio, print PDFs. Signed, short-lived URLs only; no public buckets |
| Live editing | Durable Objects, one per book, holding a Yjs document |
| Background jobs | Queues (with dead-letter queues) and Cron Triggers |
| Print PDFs | Browser Rendering, 300 DPI with 0.125 in bleed, preflight with pdf-lib |
| Auth | Better Auth on D1 for parents (email and password, or Google, SS-213); child PIN/picture login under the parent session |
| Payments | Stripe Checkout, Stripe Tax, Stripe Billing; webhooks into a Worker |
| Bot protection | Turnstile on sign-up, login and checkout |
| AI | Through AI Gateway (Claude for Story Coach, an image model for Magic Polish, TTS) |
| Email | Plunk (`packages/email`), to parents only, never child content ([docs/email.md](docs/email.md)) |

Dev, staging and prod each have their own D1, R2 and Durable Object namespaces. Test data never touches prod. Keep to Next.js features the Workers adapter supports, and build for Workers in CI from day one.

## Repo layout

An npm workspaces monorepo (Node 22, see `.nvmrc`). `apps/web/` (SS-30), `packages/db/` (SS-31), `packages/policy/` (SS-27), `packages/book-layout/` (SS-71), `workers/jobs/` (SS-33), `packages/observability/` (SS-35), `packages/ai/` (SS-34), `packages/flags/` (SS-36), `packages/text-scan/` (SS-106), `packages/email/` (SS-170), `packages/sketch-set/` (SS-56) and `workers/book-room/` (SS-121) exist so far; the other directories are **proposed** and get created by the ticket that first needs them.

```
apps/web/            Next.js app (marketing, parent, kid and editor screens)  [exists]
workers/book-room/   Durable Object for live co-editing (Yjs)                 [exists]
workers/jobs/        Queue consumers and cron (print, vendor orders, retention, backups) [exists]
packages/policy/     Authorization: can(actor, action, resource) and its tests [exists]
packages/db/         Drizzle schema, migrations, data-access modules           [exists]
packages/book-layout/ Trim, bleed, safe area and page layouts (editor, preview, print) [exists]
packages/observability/ First-party analytics (Analytics Engine), scrubbed logs [exists]
packages/ai/         AI Gateway client, AI-level checks, AI-use logging, moderation [exists]
packages/flags/      Server-side feature flags (FlagProvider, fail closed)     [exists]
packages/text-scan/  Local text checks: personal info and the word list (AI output, story text) [exists]
packages/email/      Email to parents: the Plunk adapter behind EmailSender      [exists]
packages/sketch-set/ Synthetic kid-style sketches for AI model evaluation (eval only, never deployed) [exists]
packages/ui/         Shared components, including kid-sized controls           [proposed]
docs/                Product plan, dev environment guide, Cloudflare environments
```

When one of these directories is created, add it to the root `workspaces` list if it has a `package.json`, and add a short `CLAUDE.md` inside it for area-specific rules (for example, migration rules in `packages/db`). See [apps/web/CLAUDE.md](apps/web/CLAUDE.md) for the web app, [packages/db/CLAUDE.md](packages/db/CLAUDE.md) for the schema, migrations and data access, [packages/policy/CLAUDE.md](packages/policy/CLAUDE.md) for authorization, [packages/book-layout/CLAUDE.md](packages/book-layout/CLAUDE.md) for page geometry, [workers/jobs/CLAUDE.md](workers/jobs/CLAUDE.md) for background jobs, [packages/observability/CLAUDE.md](packages/observability/CLAUDE.md) for analytics and logs, [packages/ai/CLAUDE.md](packages/ai/CLAUDE.md) for the AI client, [packages/flags/CLAUDE.md](packages/flags/CLAUDE.md) for feature flags, [packages/text-scan/CLAUDE.md](packages/text-scan/CLAUDE.md) for the shared text checks, [packages/email/CLAUDE.md](packages/email/CLAUDE.md) for email to parents, [packages/sketch-set/CLAUDE.md](packages/sketch-set/CLAUDE.md) for the synthetic sketch set used to evaluate image models, and [workers/book-room/CLAUDE.md](workers/book-room/CLAUDE.md) for live co-editing. The character library (SS-75) is described in [docs/character-library.md](docs/character-library.md), photos of paper drawings (SS-74) in [docs/paper-drawings.md](docs/paper-drawings.md), the view-only staff view (SS-190) in [docs/staff-view.md](docs/staff-view.md), the word helper and read-back (SS-78) in [docs/word-helper-read-back.md](docs/word-helper-read-back.md), and the web flipbook viewer with read-aloud (SS-102) in [docs/flipbook-viewer.md](docs/flipbook-viewer.md), and the kid and grown-up skins (SS-185) in [docs/skins.md](docs/skins.md), and the landing page and parent-only waitlist (SS-45) in [docs/waitlist.md](docs/waitlist.md), and private family share links (SS-103) in [docs/share-links.md](docs/share-links.md), and page speed and loading screens (SS-236) in [docs/page-speed.md](docs/page-speed.md).

## Commands

Run from the repo root. CI (`.github/workflows/ci.yml`) runs install, lint, typecheck, tests, the E2E tests, the schema drift check, the local D1 migration run, the restore drill, the Workers build and the Worker dry run on every PR. The slow suites run split across parallel jobs (`scripts/run-test-shard.mjs`, SS-197); each required check on `main` is a gate job with the same name that fails unless all its parts passed. CodeQL runs in its own workflow (`.github/workflows/codeql.yml`, SS-206); code scanning creates the required `CodeQL` check from its results, see [docs/development-environment.md](docs/development-environment.md).

| Task | Command |
|---|---|
| Install | `npm ci` |
| Dev server | `npm run dev` (Next.js on Node, http://localhost:3000) |
| Workers build (OpenNext adapter) | `npm run build:worker` |
| Check the Worker bundles, no deploy | `npm run check:worker` (after `build:worker`; dry runs the web app, the jobs Worker and the book-room Worker for local, dev, staging and production; needs no Cloudflare account) |
| Run the built Worker locally | `npm run preview` (workerd, http://localhost:8787) |
| Unit tests | `npm test` (Vitest, in each workspace that has tests; today `packages/db`, `packages/policy`, `packages/book-layout`, `packages/observability`, `packages/ai`, `packages/flags`, `packages/text-scan`, `packages/email`, `packages/sketch-set`, `workers/jobs` and `workers/book-room`) |
| Authorization tests only | `npm run test:authz` (policy matrix, data-access tests on a local D1, route tests, then the coverage check). A required check on `main`; see [docs/access-review.md](docs/access-review.md) |
| Authorization coverage check only | `npm run check:authz-coverage` (every route and data-access function has an authorization test) |
| Synthetic sketch set (SS-56): generate / check | `npm run sketch-set:generate` (writes `packages/sketch-set/out/`, gitignored) / `npm run sketch-set:verify`. See [packages/sketch-set/README.md](packages/sketch-set/README.md) |
| Image moderation eval (SS-58), staging only | `npm run eval:moderation --workspace packages/sketch-set -- --polish 0` (needs the staging gateway; never in CI). See [docs/moderation-eval.md](docs/moderation-eval.md) |
| Sharded test scripts find tests | `npm run check:test-shards` (CI runs `test` and `test:authz` in shards with `--passWithNoTests`; this fails if a workspace's script finds no test files at all) |
| E2E tests | `npm run test:e2e` (Playwright against `next dev` on a local D1; needs `apps/web/.dev.vars` and access to `challenges.cloudflare.com`). First flow: consent, see [docs/consent.md](docs/consent.md) |
| Lint | `npm run lint` (in `apps/web` it also runs the child-screen third-party check, see [docs/network-audit.md](docs/network-audit.md)) |
| Typecheck | `npm run typecheck` |
| DB: generate a migration after a schema change | `npm run db:generate` |
| DB: check schema and migrations are in sync | `npm run db:check` |
| DB migration (local) | `npm run db:migrate:local` (local D1 via Wrangler, in `packages/db/.wrangler`) |
| Restore drill (backup export into an empty D1, local) | `npm run db:restore-drill`. See [docs/backups.md](docs/backups.md) |
| Legal hold (staff; set, clear, show, list) | `npm run legal-hold -- <command> --env <env> --staff <handle> ...`. See [docs/legal-hold.md](docs/legal-hold.md) |
| Staff accounts (operator; list, create, reset-enrollment, disable, remove) | `npm run staff-account -- <command> --env <env> --operator <handle> ...`. See [docs/staff-auth.md](docs/staff-auth.md) |
| DB migration (remote) | CI only (`.github/workflows/deploy.yml`): `npm run db:migrate:<dev\|staging\|production>`, run before each deploy. See [docs/environments.md](docs/environments.md) |
| Deploy (dev / staging / prod) | CI only: staging on every merge to `main`; production (from `main`) and dev by running the Deploy workflow manually. See [docs/environments.md](docs/environments.md) |

## Code conventions

- TypeScript `strict` mode. No `any`; use `unknown` and narrow it. No `@ts-ignore` without a comment saying why.
- Named exports only, except where a framework needs a default export (Next.js pages and layouts).
- Small, focused modules. One responsibility per file.
- Validate all input at boundaries (route handlers, server actions, queue messages, webhooks, Durable Object messages) with zod. Verify Stripe and vendor webhook signatures.
- Errors: throw typed errors inside the app; map them to safe responses at the boundary. Never send stack traces or internal IDs to the client. Never log child content, PINs, tokens or personal information.
- Accessibility: WCAG 2.1 AA. Kid screens use touch targets of at least 48×48 px, large readable text, and don't rely on reading alone (icons, read-aloud). The drawing canvas needs accessible alternatives.
- Testing:
  - Unit tests for every policy rule, AI-level check, credit generation and retention rule.
  - Authorization tests for every data-access function.
  - E2E tests for consent, child profile creation, the approval gate (grown-up PIN) and checkout.
  - Synthetic test data only.

## Team workflow

- **Never push to `main`.** All changes go through a pull request that passes review (a Codex review for agent PRs, or the `code-review` fallback while Codex is out of usage; see below).
- Jira project key is **SS**. Reference the issue in the branch name and PR title.
- **Whose tickets, for agents:** you work for the person running the session. In Jira that is the account the Atlassian connector is signed in as (`assignee = currentUser()` in JQL; `atlassianUserInfo` gives its account ID).
  - Unless the user asks for something else, start from their assigned SS tickets that aren't Done, In Progress before To Do, and get to work on them one at a time.
  - Don't reassign a ticket, or work on one assigned to someone else, unless the user asks you to. Before you work on someone else's ticket at the user's request, reassign it to the user, so two people's agents don't work on it at once.
- **Jira tickets, for agents:** when you work on an SS ticket, keep it in step with the work:
  - When you pick up an unassigned ticket, assign it to the session's user.
  - Move it through the board's statuses as the work moves, never skipping ahead:
    - **To Do**: not started yet.
    - **In Progress**: when you start work on it.
    - **In Code Review**: when you open its PR.
    - **Done**: when its PR is merged. A PR that is closed without merging doesn't count.
  - If review sends the work back for more than small fixes, move the ticket back to **In Progress**, then to **In Code Review** again when the PR is ready.
- Branches: `<type>/SS-<number>-<short-description>`, for example `feat/SS-123-consent-flow`. Types: `feat`, `fix`, `chore`, `docs`, `refactor`, `test`.
- Commits: imperative mood, short subject (under ~72 characters), for example `Add consent check to child profile API`. Explain the why in the body when it isn't obvious.
- PR titles: `SS-123: Add consent flow`. Keep PRs small and focused; split large work.
- **Required for agents:** after opening a PR, post a PR comment `@codex review` to request a Codex code review, then run the `address-pr-feedback` skill (`.claude/skills/address-pr-feedback`) to handle the feedback. Post the comment through the REST API (`gh pr comment` uses GraphQL, which is blocked in cloud sessions):
  ```
  gh api repos/Phoenician-Studios/storybook-studio/issues/<PR number>/comments -f body='@codex review'
  ```
- **Agents merge their own PR once Codex (or the `code-review` fallback) is satisfied.** That means all of these hold on the PR's latest commit:
  - Codex's review of that commit reports no issues (its "Didn't find any major issues" comment, or a 👍 reaction), and no Codex findings are left unresolved. After pushing a fix, request `@codex review` again and wait for the new result.
    - **When Codex is out of usage**, don't wait for it: use the `code-review` skill at `high` on the PR's full diff against `main` instead (for example `code-review high <PR number>`).
      - **When it applies:** only when `chatgpt-codex-connector[bot]` replies to your latest `@codex review` request for the current head with the usage-limit message (or a failed review that follows it). A usage-limit message from any other account doesn't count (this repo is public). A review in progress (👀) isn't a reason to fall back: wait for it. After every push, request `@codex review` first.
      - **Blocking findings:** verify each finding against the code, since at `high` the skill reports candidates without verifying them. A finding blocks when it is a verified `important` finding, or a verified `security` finding that this PR adds or makes worse. Fix it (with a regression test where the change is code), push, and review the new head. Pre-existing problems, including pre-existing security ones, don't block: open a Jira ticket for each real one. Nits don't block.
      - **Round limit:** Codex rounds and `code-review` rounds share one count. After three rounds that each raise new blocking findings, stop and ask the user.
      - **Summary:** the agent that implemented the PR runs `code-review` itself, on every PR, sensitive ones included. It posts one PR comment for the head commit with its SHA, the level, and every finding with its severity and outcome (fixed, ticket, or why it isn't a problem), ending in "No blocking issues" when that is the result. Only a summary that names the current head SHA and is posted by the account the agents post from counts as that commit's review; an older summary, or one posted by anyone else, doesn't.
      - If Codex later posts findings on the current head before you merge, handle those too.
  - CI checks pass (when CI exists) and there is no merge conflict.
  - The PR checklist is complete.

  Then squash-merge through the REST API:
  ```
  gh api -X PUT repos/Phoenician-Studios/storybook-studio/pulls/<PR number>/merge -f merge_method=squash
  ```
  Agents don't wait for a human reviewer, including on PRs that change auth, consent, authorization, payments, AI or retention code. On those PRs, list any open product, legal or security decisions in the PR description so a person can follow up after the merge; an unresolved decision still means stop and ask, not merge.
- Code review: reviewers check behavior and the rules above, not just style.

### PR checklist

Copy into each PR description:

- [ ] Linked Jira issue (SS-…)
- [ ] Tests added or updated; lint, typecheck and tests pass locally
- [ ] No child data collected or processed before consent
- [ ] All data access goes through the policy layer, with authorization tests
- [ ] No third-party scripts, SDKs or trackers on child screens
- [ ] AI changes: child input first, original kept, output labeled and logged, AI level enforced server-side
- [ ] New data stored? Retention and deletion covered
- [ ] No secrets, real child data or personal information in code, fixtures or screenshots
- [ ] Accessibility checked (keyboard, contrast, 48 px targets on kid screens)
- [ ] Plans updated if this changes a product or legal decision

## For Claude Code sessions

- Read the relevant sections of both plans before a large change or a new feature.
- Before building or changing a screen, open the **Design reference** in the ticket's epic and read the boards it names with the claude-artifacts tools (`list_files`, then `read_file` with the board's path). If you can't open the mockups, tell the user; don't guess the design. On a parent, account, marketing or staff screen, style it with the grown-up skin ([docs/skins.md](docs/skins.md)); if a board still shows the old style there, follow docs/skins.md and say so in the PR.
- Follow the rules above even if a request seems to conflict; point out the conflict and ask.
- Ask before changing auth, consent, authorization, payment or deletion code paths that have no tests. Write the tests first.
- Don't invent commands, scripts or config. If a command in this file is TODO, say so.
- Run lint, typecheck and tests before pushing, and report failures honestly.
- Work on a branch and open a PR. Never push to `main`.
- After opening a PR, comment `@codex review` on it and handle the feedback with the `address-pr-feedback` skill. Merge it yourself once Codex is satisfied (or, while Codex is out of usage, the `code-review` skill finds no blocking issues), following the conditions in Team workflow. Never merge a PR you didn't open.
