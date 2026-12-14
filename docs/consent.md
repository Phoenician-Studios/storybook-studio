# Verifiable parental consent (SS-61)

COPPA requires verifiable parental consent (VPC) before any child profile, upload, AI call, recording or cookie that concerns a child (Legal Workplan §1, §2.2). This is step 2 of family set-up, after the parent account (SS-60, [auth.md](auth.md)).

## The flow

| Step | What happens |
|---|---|
| `/family` | A family without VPC is pointed to the notice. Nothing about a child can be created there yet. |
| `/consent` | The **direct notice** is shown in full first (`apps/web/lib/consent/notice.ts`), then the verification form for this environment's method, then "I have read the notice … and I agree". |
| Submit | The server action (`apps/web/lib/consent/actions.ts`) takes the actor from the session, checks the form names the *current* notice version, runs the environment's verifier and calls `recordParentalConsent`. |
| `/settings/consent` | The consent record (method, time, notice version), its history, and **Withdraw consent**. |

## What is stored

`consent_record` is append-only, one purpose per row (`packages/db/src/schema/safety.ts`):

| Field | Meaning |
|---|---|
| `purpose`, `child_profile_id` | The **scope**. `vpc` is consent for the service itself; every other purpose is a separate, non-integral disclosure (SS-62). `child_profile_id` is null for family-wide consent, which is all SS-61 records. |
| `action` | `granted` or `revoked` |
| `method` | How the parent was verified. A VPC grant always has one (a CHECK constraint) |
| `notice_version` | The direct notice the parent agreed to |
| `recorded_at` | When |
| `parent_user_id` | Who |

Every grant and revocation also writes an `audit_log` row (`consent.granted` / `consent.revoked`, resource `consent_record`, metadata: purpose, method and notice version only), in the same D1 batch as the consent row.

## Where it is enforced

- **Policy** (`packages/policy/src/can.ts`): `childDataActions` lists every action that collects, changes or passes on child data (creating or changing a child profile, books, pages and credits, uploads, approval, sharing, gallery, invites and orders). Each one needs `vpc` on the resource's family **for every actor, the family's parent included**. Children and co-authors need `vpc` for every action at all. Reading, listing and deleting stay open to the family's parent, so they can review and delete at any time.
- **Data access** (`packages/db/src/access/consent/`): the policy reads the latest row per purpose on every request, so a grant or revocation takes effect at once. Media URLs re-check `vpc` when redeemed (SS-32).

## Revoking

`revokeParentalConsent` writes a `revoked` row (and an audit row) for `vpc` and for every separate consent the family had granted, since none of those stands without VPC. From the next request children can't do anything, co-authors lose access, and no child data is written or processed. The parent can still see and delete the family's data. Granting VPC again leaves the separate consents off until the parent turns each back on.

## The verification method is pluggable

The VPC method or vendor is chosen with counsel in **SS-54** (open). Until then:

| Environment | Verifier | Effect |
|---|---|---|
| local | `localTestVerifier`: a checkbox, recorded as method `local_test` | Lets the flow and the E2E tests run. It proves nothing about who the parent is. |
| dev, staging, production | none | The notice is shown, but the consent form isn't, and the server refuses to record consent. No child data can be stored. |

To plug in the chosen method:

1. Implement `VpcVerifier` (`packages/db/src/access/consent/verifier.ts`). `verify` gets only the form's `vpc_*` fields and must validate them. A redirect or webhook vendor (card check, ID check, consent vendor) also needs a start step and a signed callback; add those behind the same interface.
2. Return it from `vpcVerifierFor` (`apps/web/lib/consent/verifiers.ts`) for the deployed environments, and put its fields in `components/consent/VerifyFields.tsx`.
3. Add its secrets with `wrangler secret put`, never in the repo.

## The notice

The notice copy is a **draft**, marked as such on screen, until counsel supplies the attorney-drafted direct notice and consent copy (Legal Workplan §4). Change `directNotice.version` whenever the wording changes in substance: a family that agreed to an older version is asked again on `/consent`.

## E2E tests

`npm run test:e2e` (Playwright, `apps/web/e2e/`) runs the flow against `next dev` on a local D1: sign-up, email verification from the local outbox, the notice, consent, the record and withdrawal. It needs `apps/web/.dev.vars` (copy `.dev.vars.example` and set the secrets) and network access to `challenges.cloudflare.com` for the Turnstile test keys. CI runs it in the `E2E tests` job.
