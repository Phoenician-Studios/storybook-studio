# docs/CLAUDE.md

Rules for editing the docs in this folder.

- The product plan in this repo is its source of truth. If it exists elsewhere (Confluence, a slide), update it here first. The legal workplan lives only in Confluence (page "Storybook Studio – Legal Workplan"); don't add it back to this repo.
- Write in plain, clear English: short sentences, active voice, no jargon without a definition. Prefer tables and lists over long paragraphs.
- When a decision changes, update `product-plan.md` and, if it affects legal requirements, the Legal Workplan in Confluence at the same time (for example, a new AI vendor touches the architecture here and the vendor terms there). Also check the root `CLAUDE.md` rules and the README.
- Note the date when you change a decision, and keep the "Working assumptions" and "Open questions" sections current.
- Mark any legal point that needs a lawyer's review with **[ATTORNEY]**. Don't present anything as legal advice. Link to primary or reputable sources and mark unverified items as uncertain.
- Mark figures that are estimates as *(estimate)*.
- This repo is public. Never add the business proposal, pricing analysis, unit economics, financials, investor material, personal information or internal links. Refer to the business proposal by name only.
- Docs-only PRs follow the same workflow as code: branch, PR, review, no pushes to `main`.
