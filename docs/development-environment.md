# Development environment setup

This guide covers the **Claude Code cloud environment** used for agent sessions on this repo. Local machine setup and the Cloudflare app environments (dev / staging / prod) come later: see Jira **SS-29** (Cloudflare environments) and **SS-30** (Next.js on Workers scaffold). This guide will grow when they land.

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
| Setup script | None for now | There's no `package.json` yet. See step 4 |

Add a host only when a real request is blocked or a build file needs it (e.g. `api.stripe.com` once Stripe work starts). Note why in the PR that needs it.

### Steps

1. Go to **claude.ai/code → Settings → Environments → New environment** (or the environment menu in a session's title bar).
2. Enter the settings from the table above and save.
3. **Cloudflare credentials:** in the environment, open **Edit → Network secrets** and add a Cloudflare API token for host `api.cloudflare.com` (Authorization header). Use a token scoped to the Storybook Studio account with the least permissions the task needs; read-only until you deploy. The proxy adds it to requests, so the token never sits in the container, the repo or the chat. **Never paste tokens into chat, commit them, or put them in environment variables.**
4. **Setup script (add when the app is scaffolded):** once `package.json` exists, add a script that installs dependencies. It runs from the folder that holds the checkout, so guard it:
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
- Keep dev, staging and prod Cloudflare resources separate (SS-29).

## 3. Coming later
- **Local setup** (Node version, `npm ci`, `wrangler dev`, `.dev.vars`): with SS-30.
- **Cloudflare dev / staging / prod resources** (D1, R2, Queues, Durable Objects): with SS-29.
- **CI** (typecheck, lint, tests, authorization test gate): with SS-28 / SS-30.
