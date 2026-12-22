# Development environment setup

This guide covers the **Claude Code cloud environment** used for agent sessions on this repo. Local machine setup for the web app is in section 3. The Cloudflare app environments (dev / staging / prod) are in [environments.md](environments.md).

## 1. Claude Code cloud environment

Claude Code sessions on claude.ai/code run in a cloud container. An **environment** decides what that container can reach (network), which variables it has, and what it installs at start (setup script).

Personal environments are private to each person, so **each developer creates their own** with the settings below. An organization admin can instead create one shared organization environment with the same settings.

### Settings to use

| Setting | Value | Why |
|---|---|---|
| Name | `storybook-studio` | Matches the repo |
| Network access | **Limited** | Least privilege. The app handles children's data, so no open internet by default |
| Package registries | Allowed | npm etc. for installs |
| MCP servers | Allowed | Atlassian (Jira/Confluence) and other connectors. Which connectors the project uses is on the Confluence page "Storybook Studio – Agent tools & connectors" |
| Allowed hosts | `api.cloudflare.com` | Wrangler and the Cloudflare API (D1, R2, Workers deploys) |
| Repositories | `Phoenician-Studios/storybook-studio` | So new sessions on this repo pick the environment |
| Environment variables | None for now | Never put secrets in variables; they're stored in plain text |
| Setup script | Installs dependencies | See step 4 |

Add a host only when a real request is blocked or a build file needs it (e.g. `api.stripe.com` once Stripe work starts). Note why in the PR that needs it.

### Steps

1. Go to **claude.ai/code → Settings → Environments → New environment** (or the environment menu in a session's title bar).
2. Enter the settings from the table above and save.
3. **Cloudflare credentials:** in the environment, open **Edit → Network secrets** and add a Cloudflare API token for host `api.cloudflare.com` (Authorization header). Use a token scoped to the Storybook Studio account with the least permissions the task needs; read-only until you deploy. The proxy adds it to requests, so the token never sits in the container, the repo or the chat. **Never paste tokens into chat, commit them, or put them in environment variables.**
4. **Setup script:** add a script that installs dependencies. It runs from the folder that holds the checkout, so guard it:
   ```bash
   if [ -f storybook-studio/package.json ]; then (cd storybook-studio && npm ci); fi
   ```
   Test it in a session before saving. A failing setup script stops sessions from starting.
5. Start a new session on this repo and pick the `storybook-studio` environment from the menu.

### Checklist before your first agent session
- [ ] Environment created with **limited** network and the hosts above
- [ ] Cloudflare token added as a **network secret**, not a variable
- [ ] Read [`CLAUDE.md`](../CLAUDE.md) (team rules, PR workflow, `@codex review` step)
- [ ] Jira access to project **SS**

## 2. Rules that apply in every environment
- Synthetic data only: never real children's names, photos or voice in tests, seeds, fixtures or screenshots.
- No third-party trackers or SDKs on child-facing screens.
- Secrets live in environment network secrets (cloud) or `.dev.vars` / Wrangler secrets (local, gitignored), never in the repo.
- Keep dev, staging and prod Cloudflare resources separate ([environments.md](environments.md)).

## 3. Local setup (web app)

| Step | Command |
|---|---|
| Use Node 22 | `nvm use` (reads `.nvmrc`) |
| Install | `npm ci` |
| Local secrets, if a feature needs them | `cp apps/web/.dev.vars.example apps/web/.dev.vars` (gitignored; placeholder values only in the example) |
| Dev server (Next.js on Node) | `npm run dev`, then open http://localhost:3000 |
| Build for Workers (OpenNext) | `npm run build:worker` |
| Check the Worker bundle without deploying | `npm run check:worker` |
| Run the built Worker locally (workerd) | `npm run preview`, then open http://localhost:8787 |
| Lint and typecheck | `npm run lint` and `npm run typecheck` |
| Unit tests | `npm test` |
| Apply DB migrations to a local D1 | `npm run db:migrate:local` |

CI runs install, lint, typecheck, tests, the E2E tests, the schema drift check, the local D1 migration run, the restore drill, the Workers build and the dry run on every PR (`.github/workflows/ci.yml`), with the slow suites split across parallel jobs. None of it needs a Cloudflare account. Deploys and remote migrations run in `.github/workflows/deploy.yml`; see [environments.md](environments.md).

Set `NEXT_TELEMETRY_DISABLED=1` and `WRANGLER_SEND_METRICS=false` if you don't want Next.js or Wrangler to send usage telemetry (CI sets both). In a cloud session with limited network, Wrangler's telemetry and update checks are blocked; that's expected and harmless.

### CodeQL code scanning

CodeQL runs from `.github/workflows/codeql.yml` (SS-206), not from GitHub's default setup.

| What | How |
|---|---|
| When | Every pull request to `main`, every push to `main`, and once a week |
| Languages | `javascript-typescript` and `actions`, one job each (`Analyze (...)`), without a build |
| Queries | CodeQL's default suite, the same as the default setup used |
| Results | Uploaded to code scanning (the repository's **Security** tab) |

**The required check.** `main` requires a check named `CodeQL`. It isn't one of the workflow's jobs. GitHub's code scanning app (`github-advanced-security`) creates it on a pull request after the results are uploaded, and it fails if the pull request adds serious alerts. If `CodeQL` is missing on a pull request, look at the two `Analyze (...)` jobs first.

**A green `CodeQL` isn't enough on its own.** When GitHub refuses an upload, it still creates the `CodeQL` check, as neutral ("Error when processing the SARIF file"). GitHub counts a neutral required check as passing. So don't merge while an `Analyze (...)` job is red, even if `CodeQL` doesn't block.

**The default setup must stay off.** While it's on, GitHub refuses the workflow's uploads and the `Analyze (...)` jobs fail. A repository admin does this once, in GitHub:

1. Open **Settings → Code security** (it may be called **Advanced Security**) and find **CodeQL analysis** under code scanning.
2. Open the menu next to **Default setup** and choose **Disable CodeQL** (or **Switch to advanced**; don't commit the workflow file GitHub offers, the repo already has one).
3. Re-run the failed `Analyze (...)` jobs on any open pull request.
4. Open **Settings → Rules → Rulesets**, the ruleset for `main`, and confirm `CodeQL` is still a required check. Its name doesn't change.

A pull request that was open before the workflow was merged gets its scan once `main` is merged into its branch.

## 4. Coming later
- **Authorization and E2E tests in CI**: with SS-28 and the first modules that need them. (Unit tests already run in CI.)
