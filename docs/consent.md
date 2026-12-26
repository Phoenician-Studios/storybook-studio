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
- **Grown-up PIN** (SS-65): giving or withdrawing VPC and turning any toggle on or off (`consent.record`, `consent.grantSeparate`) need the parent approval gate open on the session. The screens show the PIN gate in place of the controls until it is. A forgotten PIN is replaced with the account password, so withdrawal is never blocked. Interim, pending attorney review **[ATTORNEY]**. See [auth.md](auth.md#grown-up-pin-ss-65).
- **Data access** (`packages/db/src/access/consent/`): the policy reads the latest row per purpose on every request, so a grant or revocation takes effect at once. Media URLs re-check `vpc` when redeemed (SS-32).

## Separate-consent toggles (SS-62)

COPPA lets the service disclose what is **integral** to it under VPC alone; every other disclosure needs its own consent (Legal Workplan §1 item 2, §2.2). Each one is a toggle, never bundled.

**The table.** `packages/policy/src/disclosures.ts` is the integral/separate-consent table, the single source for the toggles. Each row is `integral` (no toggle), `separate` (a toggle) or `prohibited` (never allowed). Its classification follows the interim legal positions (Confluence, "Interim legal positions (pre-attorney)", SS-53): **interim, pending attorney review**. AI helpers and analytics keep their toggles as a product choice (legally they are probably covered by VPC plus notice); co-authors, share links, the gallery and narration keep theirs because the law requires it. Each row also carries the `notice` sentence the direct notice shows for it.

| Row | Class | Toggle (`purpose`) | Refused on the server while off |
|---|---|---|---|
| Printer and carrier | integral | none | |
| Payment processor | integral | none | |
| Hosting, database, storage, parent email | integral | none | |
| Safety moderation (hash matching, content-safety APIs, AI-output moderation) | integral | none | |
| Legally required reports (NCMEC, child protective services, law enforcement) | integral | none | |
| AI providers (no training, minimal retention) | separate | AI helpers (`ai_features`) | The AI client (packages/ai, SS-34) on every AI call, with the per-child AI level (SS-82) |
| Stored narration | separate | Narration recording (`narration`) | Narration recording and upload (Phase 2, SS-19, not built yet) |
| Speech-to-text provider (Azure AI Speech, real time, no retention) | separate | Voice typing (`voice_input`, SS-72, user decision 2026-12-19, interim) | `page.dictate`: the voice typing endpoint and its AI-use log row ([voice-typing.md](voice-typing.md)) |
| Invited co-authors | separate | Invited co-authors (`co_authors`) | `book.inviteCoAuthor`, and every co-author action |
| Private share links | separate | Private family share links (`share_links`) | `book.createShareLink`, and `book.viewShared` for whoever opens a link; withdrawing it turns off every link ([share-links.md](share-links.md)) |
| Public gallery | separate | Public gallery requests (`gallery`) | `book.publishToGallery` |
| First-party product metrics | separate | Product analytics (`analytics`) | `recordProductEvent` writes nothing |
| Vendors that train on data; third-party trackers; advertising or sale of child data | prohibited | none | Never used |

**Marketing email** to the parent is not in the table and is not a consent purpose: it uses only the parent's own email, never child data, so it is a parent-account opt-in, off by default (CAN-SPAM).

**Defaults.** Every toggle is off. No row means off, and VPC alone grants none of them; granting VPC again after a withdrawal leaves them off.

**Enforcement.** `decide()` (`packages/policy/src/can.ts`) refuses each row's `actions` with `consent_required` while its purpose isn't granted, whoever asks, after the action's own rule (which also lists the consent). A test checks that no action depends on a separate consent the table doesn't list for it. Features that aren't policy actions (`otherGates`) check the purpose themselves: the analytics writer already does, and the AI and narration tickets must.

**Changing a toggle.** `setSeparateConsent` (`packages/db/src/access/consent/separate.ts`) appends a `granted` or `revoked` row for that one purpose (method null, the current notice version) and a `consent.granted` / `consent.revoked` audit row, in one batch. Turning one on needs VPC (`consent.grantSeparate`); turning one off is always open to the family's parent (`consent.record`) and takes effect on the next request. Children and other families are refused.

**Concurrent changes.** D1 has no interactive transactions, so these writes don't trust the consents loaded at the start of the request. Each one puts its condition in the SQL of its batch (`packages/db/src/access/consent/writes.ts`), checked when the batch runs: a grant is written only if VPC is still granted, and a withdrawal revokes every purpose granted at that moment. A toggle turned on while VPC is being withdrawn either lands first and is revoked with it, or finds VPC gone, writes nothing, and the parent is told to give consent first. New rows are never timestamped earlier than the family's newest consent row, so "latest row wins" follows the order the writes committed in.

**Screen.** `/settings/consent` shows "Privacy and sharing" (Settings mockup board): one switch per `separate` row in table order, each its own form, locked until VPC is given. A switch moves as soon as it is pressed and saves behind that (SS-242, `components/consent/ConsentSwitches.tsx`): the page says "Saving…" until the server answers, a refused change moves the switch back to what is saved with the reason under it, and nothing is enforced from the screen. Without JavaScript the form posts and the page loads again. The labels and explanations are **draft** copy until counsel's consent flow copy (Legal Workplan §4).

**Adding a disclosure.** Add a row to the table. A new separate purpose also goes in `consentPurposes` (policy and `packages/db/src/schema/enums.ts`, with a migration for the CHECK constraint); the toggle, the gate and the tests follow from the row.

## Revoking

`revokeParentalConsent` writes a `revoked` row (and an audit row) for `vpc` and for every separate consent the family had granted, since none of those stands without VPC. From the next request children can't do anything, co-authors lose access, and no child data is written or processed. The parent can still see, download and delete the family's data on the privacy dashboard. The same batch schedules the deletion of all the family's child data 30 days later, with reminders on day 1 and day 23; giving VPC again before then cancels it (SS-66, [privacy-dashboard.md](privacy-dashboard.md#deletion-after-consent-is-withdrawn)). Interim, pending attorney review **[ATTORNEY]**. Granting VPC again leaves the separate consents off until the parent turns each back on.

## The verification method is pluggable

The VPC method or vendor is chosen with counsel in **SS-54** (open). Until then:

| Environment | Verifier | Effect |
|---|---|---|
| local | `localTestVerifier`: a checkbox, recorded as method `local_test` | Lets the flow and the E2E tests run. It proves nothing about who the parent is. |
| staging | The same test checkbox (owner decision, 2026-12-23, SS-215) | Lets the team try child profiles and books. Staging is behind Cloudflare Access and holds **made-up children only** ([environments.md](environments.md#staging-access)); the form says so. Removed when the real check lands (SS-164). |
| dev, production | none | The notice is shown, but the consent form isn't, and the server refuses to record consent. No child data can be stored. |

To plug in the chosen method:

1. Implement `VpcVerifier` (`packages/db/src/access/consent/verifier.ts`). `verify` gets only the form's `vpc_*` fields and must validate them. A redirect or webhook vendor (card check, ID check, consent vendor) also needs a start step and a signed callback; add those behind the same interface.
2. Return it from `vpcVerifierFor` (`apps/web/lib/consent/verifiers.ts`) for the deployed environments, take staging out of `testVerifierEnvs`, and put its fields in `components/consent/VerifyFields.tsx`.
3. Add its secrets with `wrangler secret put`, never in the repo.

## The notice

The notice copy is a **draft**, marked as such on screen, until counsel supplies the attorney-drafted direct notice and consent copy (Legal Workplan §4). Its content follows the interim legal positions (SS-112) and the elements of 16 CFR §312.4(c)(1): consent is required and nothing is collected without it; what is collected and how it's used; the recipients by name or category, including the public, the safety providers and the legal-report recipients; that the parent can consent to collection without consenting to disclosure, except what is integral; the retention schedule inline; how to give consent; and placeholders for the online-notice link and the operator's contact details until the company exists.

The recipient lists are generated from the disclosures table (each row's `notice` sentence) and the retention table from `retentionSchedule` (`packages/policy/src/retention.ts`), which the retention jobs (SS-115) read too ([retention.md](retention.md)); the public privacy notice (`/privacy`) renders the same table. Change `directNotice.version` whenever the wording changes in substance, including a change to either table. Records already made keep the version they were made under; only new consents record the new one, and a family that agreed to an older version is asked again on `/consent`.

## E2E tests

`npm run test:e2e` (Playwright, `apps/web/e2e/`) runs the flow against `next dev` on a local D1: sign-up, email verification from the local outbox, the notice, consent, the record and withdrawal. It needs `apps/web/.dev.vars` (copy `.dev.vars.example` and set the secrets) and network access to `challenges.cloudflare.com` for the Turnstile test keys. CI runs it in the `E2E tests` job.
