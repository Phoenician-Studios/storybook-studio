# docs/CLAUDE.md

Rules for editing the plans in this folder.

- The copies in this GitHub repo are the source of truth. If a plan exists elsewhere (a shared doc, a slide), update it here first.
- Write in plain, clear English: short sentences, active voice, no jargon without a definition. Prefer tables and lists over long paragraphs.
- When a decision changes, update **both** plans in the same PR if it affects both (for example, a new AI vendor touches the architecture in `product-plan.md` and the vendor terms in `legal-plan.md`). Also check the root `CLAUDE.md` rules and the README.
- Note the date when you change a decision, and keep the "Working assumptions" and "Open questions" sections current.
- Mark any legal point that needs a lawyer's review with **[ATTORNEY]**. Don't present anything as legal advice. Link to primary or reputable sources and mark unverified items as uncertain.
- Mark figures that are estimates as *(estimate)*.
- This repo is public. Never add the business proposal, pricing analysis, unit economics, financials, investor material, personal information or internal links. Refer to the business proposal by name only.
- Docs-only PRs follow the same workflow as code: branch, PR, review, no pushes to `main`.
