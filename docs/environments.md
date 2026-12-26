# Cloudflare environments (dev / staging / production)

Set up with Jira **SS-29**. Each environment has its own Worker, D1 database, R2 bucket and queues, so test data never reaches production. The config is `apps/web/wrangler.jsonc`; the deploy pipeline is `.github/workflows/deploy.yml`.

## Resources

| | dev | staging | production |
|---|---|---|---|
| Wrangler environment (`--env`) | `dev` | `staging` | `production` |
| Worker | `storybook-studio-web-dev` | `storybook-studio-web-staging` | `storybook-studio-web-production` |
| D1 (binding `DB`) | `storybook-studio-dev` | `storybook-studio-staging` | `storybook-studio-production` |
| R2 (binding `MEDIA`, private) | `storybook-studio-dev-media` | `storybook-studio-staging-media` | `storybook-studio-production-media` |
| Jobs Worker (SS-33) | `storybook-studio-jobs-dev` | `storybook-studio-jobs-staging` | `storybook-studio-jobs-production` |
| Job queues (SS-33), each with a `-dlq` | `storybook-studio-dev-{print-render,vendor-submit,ai-jobs,retention}` | `storybook-studio-staging-…` (same four) | `storybook-studio-production-…` (same four) |
| Backups bucket (SS-35, private, 30-day expiry) | `storybook-studio-dev-backups` | `storybook-studio-staging-backups` | `storybook-studio-production-backups` |
| Analytics Engine dataset (SS-35, binding `ANALYTICS`) | `storybook_studio_dev_product_events` | `storybook_studio_staging_product_events` | `storybook_studio_production_product_events` |
| `APP_ENV` var | `dev` | `staging` | `production` |
| Reachable at | nowhere (closed) | `https://staging.storybookstudio.digital` (SS-195), team only, behind Cloudflare Access | nowhere (closed; it will be `storybookstudio.digital`, SS-47) |
| Deployed by | manual run of the Deploy workflow (any branch) | CI on every merge to `main` | manual run of the Deploy workflow from `main` |

The top level of `wrangler.jsonc` is **local only** (`npm run preview`, `wrangler dev`, the dry run). Its D1 ID is an all-zero placeholder, so `wrangler deploy` without `--env` fails rather than creating a fourth Worker.

- **Durable Objects:** a namespace belongs to the Worker that declares the class, and each environment has its own Worker, so each gets its own namespace when the first class ships (`workers/book-room`). Add the binding and the migration to every environment then.
- **Queues:** the four job queues, their dead-letter queues, retries and the nightly retention cron are described in [background-jobs.md](background-jobs.md) (SS-33). `workers/jobs` consumes them; `apps/web` produces to `print-render`, `vendor-submit` and `ai-jobs`. The original `storybook-studio-<env>-jobs` and `-jobs-dlq` queues from SS-29 are no longer bound to anything.
- **Public access:** only **staging** is reachable, on its custom domain and only through Cloudflare Access (SS-162, SS-195, see [Staging access](#staging-access) below). `workers_dev` is off everywhere, and dev and production have no routes, so they are not reachable from the internet. `preview_urls` are off everywhere. The production domain is still open (SS-47). Production must stay closed to real families until the consent flow is reviewed and live (product plan, section 8).
- **R2** buckets are private (no public bucket or `r2.dev` URL). Files are served through signed, short-lived URLs only; see [media-storage.md](media-storage.md) (SS-32), including the `raw/` lifecycle rule.

The web Worker is placed beside D1 (`placement.region`, `aws:us-east-1`), because every database here runs in eastern North America (SS-236, [page-speed.md](page-speed.md)). Give a database created elsewhere, and its Worker, a region of their own.

## Staging access

Staging is for the team only (SS-162). A Cloudflare Access application covers its hostname and lets in **only members of the Storybook Studio team Access group, managed in the Zero Trust dashboard** (Zero Trust → Access → Access groups). Everyone else is stopped at the Access login before any request reaches the Worker. Sessions last about 24 hours.

**Only synthetic data on staging.** Staging has real sign-up and child-profile screens, but it is a test environment. Never enter a real child's name, photo, voice, drawing or details, or a real family's address. Use made-up names (for example "Test Parent", "Pip") and an email address you own. Parent verification there is a test checkbox that proves nothing (SS-215, [consent.md](consent.md#the-verification-method-is-pluggable)), so nothing else stops a real child's details from being entered.

### How a team member signs in

1. Open https://staging.storybookstudio.digital. You land on the Cloudflare Access login.
2. Choose **One-time PIN** and enter your email address, or choose **Cloudflare** if you are a member of the Cloudflare account.
3. For a one-time PIN, open the email from Cloudflare Access and enter the code. It only works for addresses in the team group; other addresses get no usable code.
4. You are now on staging for about 24 hours. To sign out of Access, open `/cdn-cgi/access/logout` on the staging URL.

To add or remove a person, edit the Storybook Studio team Access group in the Zero Trust dashboard. Don't add emails to the Access application's policy directly, and don't write the group's addresses in this repo, Jira or PRs.

### What protects it

| Piece | Where |
|---|---|
| Access application "Storybook Studio staging (custom domain)" (self-hosted, `staging.storybookstudio.digital`), identity providers One-time PIN and Cloudflare, session 24 h | Zero Trust → Access → Applications |
| Its one policy: Allow, include the Storybook Studio team group (by reference) | The application's Policies tab |
| A custom domain for `env.staging` only; `workers_dev: false` and `preview_urls: false` everywhere | `apps/web/wrangler.jsonc` |
| The `storybookstudio.digital` zone on the Storybook Studio Cloudflare account (the custom domain needs Cloudflare DNS) | Cloudflare dashboard → the domain |
| Smoke check: without an Access login, `/`, `/sign-up`, `/sign-in`, `/api/auth/get-session`, `/family`, `/admin/review` and `/media/…` must each redirect to the Access login | `npm run smoke:staging` (`apps/web/scripts/smoke-staging.mjs`); CI runs it after every staging deploy |

The Access application must exist before an environment gets a custom domain, a route or `workers_dev`, and it must keep covering the hostname. Preview URLs (`<version>-storybook-studio-web-staging.…workers.dev`) are not covered by it, which is why they stay off. If the smoke check fails, treat staging as public: remove the staging custom domain (or fix the Access application) first, then investigate.

Until SS-195 staging was on its `workers.dev` URL. That address is off now; its old Access application "Storybook Studio staging" still covers the hostname and can be deleted.

Staff sign-in (`/admin`, SS-171) is on the same host, so this application covers it too. Production needs its own Access application on the `/admin` path: see [staff-auth.md](staff-auth.md#cloudflare-access).

The smoke check can't sign in, so it doesn't prove what a team member sees. After a change to Access, a team member signs in as above and opens `/sign-in`.

### The staff admin surface (SS-110)

The staff review queue lives at `/admin/review` in the same Worker. On staging, the Access application above covers the whole hostname, so `/admin` is behind it with no extra application (checked on 2026-12-14: one self-hosted application on the staging `workers.dev` host, no path). Access is the outer layer only: the app itself lets in only a verified staff session with the admin role (`currentStaff`, staff sign-in from SS-171), and answers 404 to everyone else, team members on staging included.

Production has no Access application today because it isn't reachable. Before production opens (SS-47), add a self-hosted Access application on the production hostname's `/admin` path for the staff group, on the free Zero Trust plan, and add `/admin/review` to a production smoke check. Dev stays closed.

## Deploying and migrating

Deploys and remote migrations run in CI only, with the `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID` GitHub Actions secrets. They aren't run from laptops or agent sessions.

| When | What runs |
|---|---|
| Every same-repo pull request | Read-only access check: one `SELECT` on each environment's D1 schema. Nothing is written |
| Merge to `main` | Build, apply D1 migrations, deploy **staging** |
| Actions → Deploy → Run workflow → `production` (from `main`) | Build, apply D1 migrations, deploy **production** (the manual promotion) |
| Actions → Deploy → Run workflow → `dev` (any branch) | Build, apply D1 migrations, deploy **dev** |

Migrations are applied before the new code is deployed, so they must be backwards compatible with the code still running (see `packages/db/CLAUDE.md`).

The commands CI runs, from the repo root:

| Task | Command |
|---|---|
| Apply D1 migrations | `npm run db:migrate:dev`, `db:migrate:staging`, `db:migrate:production` |
| Deploy (after `npm run build:worker`) | `npm run deploy:dev`, `deploy:staging`, `deploy:production` (the web app, then the jobs Worker) |

## Secrets

- App secrets (auth keys, Stripe, AI Gateway and so on) are set per environment with `wrangler secret put <NAME> --env <dev|staging|production>`, from `apps/web`, with a different value in each environment. Never reuse a key across environments.
- `D1_EXPORT_API_TOKEN` (jobs Worker, set from `workers/jobs`) lets the nightly backup call the D1 export API (SS-35). A token with **Account → D1 → Edit** only. Until it is set, the backup fails closed and alerts. See [backups.md](backups.md).
- `AI_GATEWAY_LOGS_TOKEN` (jobs Worker, set from `workers/jobs`) lets the nightly job delete AI Gateway log entries older than 30 days (SS-168). A token with **Account → AI Gateway → Edit** only, on this account (no zone, no other account). Until it is set, the job fails and alerts every night. See [ai-gateway.md](ai-gateway.md#logs-interim-pending-attorney-review).
- `MEDIA_SIGNING_KEY` signs the media URLs (SS-32). Each environment needs its own; until it is set, media fails closed. See [media-storage.md](media-storage.md).
- `BETTER_AUTH_SECRET` and `TURNSTILE_SECRET_KEY` (SS-60) sign parent sessions and check Turnstile. With the `APP_URL` and `TURNSTILE_SITE_KEY` vars and an email sender, they turn on parent sign-up and sign-in. Until all are set, auth fails closed (503). Staging has all of them. See [auth.md](auth.md).
- `PLUNK_SECRET_KEY` and `EMAIL_FROM` (SS-170) turn on email to parents through Plunk: the web app's verification email and the jobs Worker's retention emails. Set both on **both** Workers (from `apps/web` and from `workers/jobs`), a different key per environment (one shared Plunk project, SS-195). Set on staging; not on dev or production. Unset: no email (sign-up fails closed, retention emails skip). Half set: alerts. See [email.md](email.md).
- `STAFF_AUTH_SECRET` (SS-171) signs staff sessions, encrypts TOTP secrets and keys recovery-code hashes. At least 32 characters, different per environment and from `BETTER_AUTH_SECRET`. With `APP_URL`, `TURNSTILE_SITE_KEY` and `TURNSTILE_SECRET_KEY` it turns on staff sign-in under `/admin`; until it is set, staff sign-in fails closed (503). See [staff-auth.md](staff-auth.md).
- `NEXT_SERVER_ACTIONS_ENCRYPTION_KEY` (SS-227) is a build secret, not a Worker one: add it to each GitHub Environment (`dev`, `staging`, `production`), 32 random bytes in base64 (`openssl rand -base64 32`), a different value in each. Next.js makes the IDs of server actions from it, so with a stable key a page that was open during a deploy keeps saving. Unset, each build makes its own key, those pages get a 409 on every save, and the deploy logs a warning. Changing it does the same once. An action that was renamed, moved or removed is still refused; `OutdatedPageNotice` then asks the person to copy their words and reload.
- Locally, use `apps/web/.dev.vars` (gitignored). Commit only `.dev.vars.example` with placeholders.
- Deploy tokens: the deploy jobs read `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID`. Today they are repository secrets, shared by all three environments. To give each environment its own token, add a secret with the same name to the GitHub Environment (`dev`, `staging`, `production`); it overrides the repository secret for that job.
- The PR access check never runs in a GitHub Environment, so PR code never gets an environment's deploy token. It reads `CLOUDFLARE_READONLY_API_TOKEN` (a repository secret with **D1 Read** only) and falls back to the repository `CLOUDFLARE_API_TOKEN`. Add the read-only token before you remove the shared repository token.

## Approvals for production

The deploy job runs in the GitHub Environment of the same name (GitHub creates it on first use). To require a person to approve each production deploy, add required reviewers in **Settings → Environments → production → Deployment protection rules**, and limit it to the `main` branch under **Deployment branches and tags**.
