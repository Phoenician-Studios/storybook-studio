# Access review checklist

D1 has no row-level security. Family and child isolation is enforced in code: the policy layer (`packages/policy`, `can(actor, action, resource)`) and the data-access modules that call it (`packages/db/src/access`). CI blocks merges when authorization tests fail (SS-28). Those tests only check what they're written to check, so a person also reviews access on a regular schedule (product plan §7, Known trade-offs). The review also feeds the annual review in the written information security program that COPPA requires (Legal Workplan §2.2).

## When

- **Every quarter**, starting before the first real family signs up. *(Proposed cadence; the owner of the information security program confirms it.)*
- **Before launch**, and before each feature that adds a new kind of access: co-authors, share links, the public gallery, staff tools, schools.
- **After an incident** involving access to family data, or a change in who works on the project.

## How to record it

Open a Jira task in the SS project titled `Access review YYYY-QN`, copy this checklist into it, tick each item, and link the findings. Any finding that needs a code change gets its own ticket. Don't put personal information, account names or internal URLs in the repo or the PR: they go in the Jira task.

## Checklist

### 1. Policy against the plans

- [ ] Read `packages/policy/src/rules.ts` against the product plan (§2 roles, §4 creation journey, §7 architecture) and CLAUDE.md's non-negotiable rules. Every rule still matches a written decision.
- [ ] Read the exhaustive matrix (`packages/policy/test/exhaustive.authz.test.ts`). Every allowed cell is one you'd defend to a parent. Cells changed since the last review have a PR that says why.
- [ ] Children still can't buy, share, publish, invite or message. The grown-up PIN still gates approving, sharing, publishing, inviting, printing and deleting the family.
- [ ] Each non-integral disclosure (narration, gallery, co-authors, share links, analytics, AI helpers) still has its own consent purpose and row in `packages/policy/src/disclosures.ts`, and is checked by the actions and features that need it.
- [ ] Staff (`admin`) can read family content only while it is under review (an open moderation flag or print job), and nothing else beyond the audit log.

### 2. Tests and the CI gate

- [ ] The `Authorization tests` check is still required on `main` (repository ruleset), with no bypass list that wasn't agreed.
- [ ] `npm run test:authz` passes on `main`, and its test count hasn't dropped without a reason.
- [ ] `apps/web/authz-exempt.json` (and any other app's exemption list) only holds routes that never touch family data, and each reason is still true.
- [ ] Every data-access function has allowed, denied and cross-family cases in `packages/db/test/access/`, not just a call. The coverage check only proves the call exists.
- [ ] Anything that serves requests outside `apps/*` (Durable Objects, queue consumers, cron in `workers/*`) goes through `packages/db/src/access` and has authorization tests. The coverage check scans each worker's main module and `src/handlers/` (SS-33); check that `authz-exempt.json` entries in `workers/*` still touch no data.
- [ ] No code outside `packages/db/src/access` queries D1, R2 or Drizzle (the ESLint boundary from `@storybook-studio/policy/eslint` is still spread into every app and worker config).

### 3. Production access

- [ ] Sample the `audit_log` denials since the last review. Look for cross-family attempts (`outside_family`), repeated `not_found` from one actor (ID probing) and spikes. Explain or ticket each pattern. Don't copy child content into the review: IDs only.
- [ ] Co-author access ends when the family revokes `co_authors` consent or removes the contributor. Check a few revoked families.
- [ ] Share links that should have expired or been revoked no longer work, and `share_link` holds no row past its expiry outside a legal hold; `share_link_view` still holds no identifier of a visitor ([share-links.md](share-links.md)).
- [ ] R2 objects are served only through signed, short-lived URLs issued after a policy check. No bucket is public. *(Once R2 is wired, SS-32.)*

### 4. People and credentials

- [ ] List everyone with access to the Cloudflare account (D1, R2, Workers), the GitHub repository (admin and write), Stripe, the AI Gateway and the staff tools. Remove anyone who no longer needs it.
- [ ] Every staff account that can act as an `admin` actor belongs to a current person, uses multi-factor sign-in, and has a reason to be there.
- [ ] Read the staff view trail (`staff_view_session`, SS-190, [staff-view.md](staff-view.md)) since the last review: every view has a support reason, and no account views families without one.
- [ ] API tokens (Cloudflare, GitHub Actions secrets, `wrangler secret` values) are least-privilege, owned by a current person or service, and rotated on the agreed schedule. No secret is in the repo, chat, Jira or Confluence.
- [ ] Remote D1 access (`wrangler d1 execute --remote`) is limited to the people who need it, and test data never touches prod.

### 5. Close out

- [ ] Findings ticketed, owners named, the Jira task closed and linked from the information security program's review log.
- [ ] If the review changed a product or legal decision, the product plan or the Legal Workplan is updated too.
