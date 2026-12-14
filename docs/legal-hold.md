# Legal holds (SS-167)

A legal hold pauses **every deletion** of a family's data: the parent's own deletions, the 30-day deletion after a consent withdrawal, and every nightly retention rule. It exists so we keep what a law requires us to keep after a report to NCMEC (SS-108), a report to child protective services (SS-109), a law-enforcement preservation request, or a lawsuit.

**Interim, pending attorney review.** The periods and rules below follow the Confluence page "Storybook Studio – Interim legal positions (pre-attorney)" where it answers, and SS-167's own research where it doesn't (marked). A licensed attorney must confirm them before launch.

## What a hold is

- A hold has a **reason code** from a closed list and an **expiry**. Staff never type a reason: nothing about the child, the content or the report is written down.
- A family can have several holds, at most one active per code. The family is on hold (`family.legal_hold`) while any of them is active; the flag is recomputed from the holds on every change.
- Every change writes one **audit event** (`legal_hold_event`): who (staff handle, or `job:retention`), the kind (`set`, `extended`, `cleared`, `expired`), the code, the expiry, the previous expiry for an extension, whether the family was held before and is held after, and the clear reason. IDs, codes, dates and flags only.
- Holds and their events live in their own tables, apart from `audit_log`, which a family's parents may read. A parent never learns of a hold. Policy denials (a parent trying an action) still go to `audit_log` as `authz.denied`, with the action and reason only.

## Reason codes

From `legalHoldTerms` in [packages/policy/src/legalHold.ts](../packages/policy/src/legalHold.ts), the single source the code reads.

| Code | Default expiry | Shortest allowed | Ends early with | Basis (interim) |
|---|---|---|---|---|
| `ncmec_report` | 1 year | 1 year | `set_in_error` only | 18 U.S.C. §2258A(h) as amended by the REPORT Act (Pub. L. 118-59): preserve "for 1 year after the submission to the CyberTipline" (§2258A(h)(1); longer is allowed, (h)(5)). Interim positions, SS-108; text verified 2026-12-14 ([LII](https://www.law.cornell.edu/uscode/text/18/2258A)) |
| `law_enforcement_request` | 90 days | 90 days | `set_in_error`, `released_by_authority` | 18 U.S.C. §2703(f)(2): preserve 90 days after a governmental request, "extended for an additional 90-day period upon a renewed request" (extend the hold). Researched for SS-167; text verified 2026-12-14 ([LII](https://www.law.cornell.edu/uscode/text/18/2703)) |
| `abuse_investigation` | 1 year | none | any | Interim positions, SS-109: keep the book and its history 1 year after a CPS report, or as the authorities ask |
| `litigation` | 1 year | none | any | No statutory period: the duty to preserve runs while litigation is pending or reasonably anticipated (FRCP 37(e)). The 1-year expiry forces a review; extend while the matter is open. Researched for SS-167 |

- No hold is set more than **2 years** ahead (`legalHoldMaximumDays`). A longer hold is extended, which writes a new audit event, so none is indefinite.
- An extension only moves the expiry **later**. To shorten a hold, clear it (where the code allows) and set a new one.
- "Shortest allowed" runs from when the hold was set. Set an `ncmec_report` hold **before or when** the CyberTipline report is submitted, so its year covers the statutory year.
- Clear reasons: `set_in_error` (wrong family, or no report was made), `matter_closed`, `released_by_authority`. `expired` is recorded only by the nightly sweep.

## When it ends

- **Account deletions (SS-165).** A parent who asks to delete the whole account while the family is held gets the same generic message; the request is recorded (`account_deletion`, pending) and the `account-deletions` rule, which runs right after `legal-hold-expiry`, deletes the account the night the hold ends. A closed account on hold keeps its consent records, audit log and orders past their periods until the hold ends (`closed-accounts` skips it).
- **Expiry.** The nightly retention sweep (`workers/jobs`, rule `legal-hold-expiry`, the first rule of the sweep) ends every hold past its expiry and writes an `expired` event. If no other hold is active, the flag goes off and the deletions the hold paused run **in the same sweep**: the withdrawal deletion at once (its 30 days have passed), the other rules as their conditions say. Rules that need a warning first (untouched drafts, inactive accounts) record the warning now and delete after the warning period, as for any family; a held family gets no warnings while held.
- **Staff clear it** (below). Deletions resume at the next nightly sweep; the parent can delete again at once.
- **Records.** The hold and its events are deleted **3 years** after the hold ended (`legalHoldRecordDays`), by the same rule, matching the audit-log row of the published schedule. A hold whose family row is gone (no app path deletes a held family) is ended once past its expiry, so it can't stay active forever.

The published retention schedule's `safety_holds` row says this in plain words ([retention.md](retention.md); direct notice `direct-notice-2026-12-interim-6`).

## What the family sees

Nothing changes for the family. A parent whose deletion is paused sees only: "We can’t delete this right now. Please contact us and we’ll help." (`/settings/privacy?error=held`), never the reason. Their data download still works and says nothing about a hold. Support must not explain a hold to the family either: follow the SS-108/SS-109 SOP, which says not to tip off the uploader or notify the parent by default.

Interim position, pending attorney review: the download stays open during a hold (COPPA §312.6 gives the parent a right to review what we hold about their child, and refusing it would itself be a signal). The attorney must confirm this, and that a hold may override a parent's deletion request.

## Staff procedure

Staff sign-in exists since SS-171 ([staff-auth.md](staff-auth.md)), and the admin queue (SS-110) builds on it. Until the admin UI sets and clears holds, a hold is changed only with the staff CLI, run by a person from a checkout of this repo. No web route or server action exists for it yet.

**Who may run it:** only staff on the safety rota (SS-108/SS-109), and only with Cloudflare credentials that have D1 access to the environment (`wrangler login`, or a `CLOUDFLARE_API_TOKEN` with Account → D1 → Edit). Those credentials are what keeps everyone else out; `--staff` records which staff member made the change. Use your staff handle (lowercase letters, digits, dashes), never your name or email. Since SS-171 it must be an **active staff account** in that environment (`npm run staff-account -- list`); while the environment has no staff accounts yet, the CLI runs and prints a warning. This catches a mistyped or made-up handle; it doesn't prove who is typing.

```sh
npm ci
# See a family's holds and history
npm run legal-hold -- show  --env production --staff <handle> --family <family-id>
# Every active hold, soonest expiry first (review weekly)
npm run legal-hold -- list  --env production --staff <handle>
# Put a family on hold: prints the change first, then --apply makes it
npm run legal-hold -- set   --env production --staff <handle> --family <family-id> --reason ncmec_report
npm run legal-hold -- set   --env production --staff <handle> --family <family-id> --reason ncmec_report --apply --confirm-env production
# Extend (same code, later date; the hold covers the whole day, UTC)
npm run legal-hold -- set   --env production --staff <handle> --family <family-id> --reason law_enforcement_request --expires 2027-06-30 --apply --confirm-env production
# End a hold early
npm run legal-hold -- clear --env production --staff <handle> --family <family-id> --reason litigation --clear-reason matter_closed --apply --confirm-env production
```

- `--env` is `local`, `dev`, `staging` or `production`. The CLI finds that environment's database in `apps/web/wrangler.jsonc`; never type a database ID. `local` uses the local D1 from `npm run db:migrate:local`.
- `set` and `clear` only print what they would do unless `--apply` is given; on production they also need `--confirm-env production`.
- The CLI goes through the same policy layer as the app, as a staff (admin) actor: `legalHold.set`, `legalHold.clear`, `legalHold.read` and `legalHold.list` allow staff only, and deny every parent, child and job.
- Output holds IDs, codes and dates only. Don't paste it anywhere but the case's ticket, and keep tickets to IDs (SS-108 SOP).

**Steps for a new case:**

1. Find the family ID from the flagged book (admin queue, or the moderation flag's `family_id`).
2. `set` with the right code, without `--apply`, and check the family and the expiry.
3. Run it again with `--apply`. Record the family ID, code and expiry date in the case ticket.
4. Make the report (CyberTipline, CPS) as the SOP says.
5. Each week, `list` and review holds expiring in the next 30 days: extend any whose matter is still open (a renewed preservation request, an open lawsuit, an authority asking for more time). A hold that isn't extended ends on its own at its expiry.

**After a database restore** ([backups.md](backups.md)): a restore brings back holds as they were at the backup. Re-apply any hold set or extended since then, from the case tickets, before the next nightly sweep.

## Code

| Where | What |
|---|---|
| `packages/policy/src/legalHold.ts` | Reason codes, clear reasons, the terms per code, the maximum and the record period |
| `packages/policy/src/rules.ts` | `legalHold.read`, `.list`, `.set`, `.clear`: staff only (`staff_only` for everyone else); `.expire`, `.purgeRecords`: the retention job only |
| `packages/db/src/schema/legalHold.ts`, migration `0014_add_legal_hold.sql` | `legal_hold` (one active per family and code) and `legal_hold_event` (the audit trail) |
| `packages/db/src/access/legalHold.ts` | `setLegalHold`, `clearLegalHold`, `getFamilyLegalHolds`, `listActiveLegalHolds`, `expireLegalHolds`, `purgeLegalHoldRecords`. Each change is one D1 batch: the hold, its event and the family's flag |
| `packages/db/scripts/legal-hold/` | The staff CLI (`cli.ts`: arguments, validated with zod, the `--staff` check and commands; `main.ts`: the entry point; the connection is `scripts/shared/d1.ts`) |
| `workers/jobs/src/handlers/retention.ts` | `legalHoldExpiryRule` (`legal-hold-expiry`), first in the sweep, enforcing the `safety_holds` row |

Tests: `packages/policy/test/legalHold.test.ts` and the matrix rows, `packages/db/test/access/legalHold.authz.test.ts` (allowed, denied, cross-family, expiry, clear, deletion resuming, an audit event per change), `packages/db/test/legal-hold-cli.test.ts`, and the `legal-hold-expiry` cases in `workers/jobs/src/handlers/retention.authz.test.ts`.

## Open items

- **[ATTORNEY]** Every period and rule above; that a hold may override a parent's COPPA deletion request; that the download stays open during a hold; the REPORT Act's storage standard (NIST CSF) for preserved material (SS-108).
- **Move set and clear to the admin UI (SS-110).** Staff sign-in exists (SS-171) and the CLI now checks `--staff` against the staff accounts, but that only catches typos: anyone with D1 credentials for the environment can run the CLI, and could also write to the staff tables. A signed staff token wouldn't help, since the CLI can't check it without the Worker's `STAFF_AUTH_SECRET`, and whoever holds the secret could mint one. Recommendation: SS-110's admin UI replaces the CLI for `set` and `clear`, with the actor from `currentStaff()`; keep the CLI for break-glass use. See [staff-auth.md](staff-auth.md#legal-hold-cli-and---staff).
- **Scope.** A hold pauses deletion of the whole family's data. Holding only the reported book (SS-109 says "a legal hold on the book") would need per-book holds; until then the family-wide hold keeps more than needed, never less.
- **Remote run untested from CI.** The CLI's `local` path is tested; the remote path (Wrangler remote bindings) has to be tried once on dev by a person with credentials.
