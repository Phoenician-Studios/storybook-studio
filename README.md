# Storybook Studio

*Working name.* A web app where children, parents, or both together write and illustrate their own storybooks, then receive a digital flipbook and a professionally printed book shipped home.

> **AI-powered, kid-made.** You're the authors and illustrators. We're the publisher.

## Docs
- [Product plan](docs/product-plan.md): vision, roles, creation journey, AI principles, collaboration, safety and privacy, architecture, roadmap.
- Legal workplan: kept in Confluence, not in this repo (page "Storybook Studio – Legal Workplan"). It covers COPPA, state privacy laws, AI, IP, safety and commerce, to brief an attorney (not legal advice).
- [Development environment](docs/development-environment.md): Claude Code cloud environment setup for agent sessions and local setup for the web app.

## Stack (decided)
Next.js on Cloudflare Workers · D1 · R2 · Durable Objects (live co-authoring) · Queues · Browser Rendering (print PDFs) · Better Auth · Stripe. See [section 7 of the plan](docs/product-plan.md#7-architecture-cloudflare-stack-decided).

## Status
Phase 1 build has started. The Next.js app scaffold runs on Cloudflare Workers (`apps/web`); see [CLAUDE.md](CLAUDE.md#commands) for commands.
