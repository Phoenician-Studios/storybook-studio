# Staff review queue (SS-110)

The admin moderation and print-QA queue (product plan §2 Admin / moderator, §6 Moderation, §9 Safety metrics). Staff look at what moderation flagged and at print orders that need a check, read the book on demand, and decide.

**Interim, pending attorney review.** The child-safety rules below follow the abuse-disclosure protocol (SS-109) on the Confluence page "Storybook Studio – Interim legal positions (pre-attorney)". An attorney and a child-safety expert must confirm them before launch.

## Who gets in

| Layer | What it does |
|---|---|
| Cloudflare Access (staging) | The Access application on the staging host covers `/admin` too ([environments.md](environments.md#the-staff-admin-surface-ss-110)). Production needs its own application on `/admin` before it opens |
| `currentStaff()` (`apps/web/lib/staff/session.ts`, SS-171) | The verified staff session (password and TOTP) of an enrolled, enabled admin, as an `AdminActor`; null for everyone else, parents and kid mode included. See [staff-auth.md](staff-auth.md) |
| `(admin)` layout and each page | 404 without a staff actor, before anything loads. A parent or kid-mode session is never staff |
| Policy (`packages/policy`) | `staffQueue.review` (the queue), `staffReview.viewContext` and `staffReview.decide`: staff only, and only on a book that is under staff review (an open flag, a review hold or an active print job). Parents, children, co-authors, other families and jobs are denied |

## What the queue lists

`listReviewQueue` returns IDs, categories, fields and times only, never the book's words. Child-safety categories come first, then oldest first. At most 200 of each kind.

- **Open flags**: AI output (SS-159, the output was dropped), story text (SS-106), and images (SS-107: the image is hidden; "Show the flagged image" opens it, audited. Approving shows it to the family again; blocking keeps it hidden. See [image-moderation.md](image-moderation.md)). A flag shows its decision so far (`change_requested` or `escalated`), whether the current reviewer escalated it, and whether the words changed since a change request.
- **Held books**: `needs_review` (the retention backstop deleted a flag nobody resolved, see below) or `blocked` (by a reviewer).
- **Flagged print orders**: a print job whose file failed preflight, or an active job whose book has an open flag or a hold. A book in the queue only for its print job can be blocked from its item page; fixing and re-queueing a print file belongs to the print pipeline (not built yet).

## Reading the book

Nothing is copied into a flag. A reviewer opens the book's words and pages on demand, read live from D1. Every view writes an `audit_log` row (`staffReview.viewContext`) before anything is returned.

| Function | Returns |
|---|---|
| `viewReviewText` | The flagged field's current text (a held book: every text field). A suggestion isn't stored yet, so it shows as not stored |
| `viewReviewPage` | The page's text, layout, the picture the book shows (a chosen AI version made from the current original, else the child's original) and the original, and the age band of a child writer. Only the age band: no nickname or anything else about the child (the protocol allows at most page text, nickname and age band) |
| `issueReviewPictureUrl` | A short-lived signed URL for one picture in the book (SS-32), including one image moderation hides (SS-107: a review grant the family's URLs never carry) |

## Decisions

Every decision needs a reason code from a closed list (`reviewReasonCodes`). There is no free-text note, so a reviewer never copies a child's words into the log. The change and its `audit_log` row (`staffReview.<decision>`: staff actor, item, reason code, time) land in one batch.

| Decision | On a flag | On a held book |
|---|---|---|
| Approve | Resolves it. The release gate stops counting it. On stored text it carries the revision of the words the reviewer read, and is refused (`content_changed`) if they changed since | Clears the hold, accepting the book's words as the reviewer read them: it carries every text field's revision and is refused if any changed. Words that still trip the filter get a resolved reviewer decision in the same batch, so the release gate doesn't raise them again (the backstop deleted the original flags). Open flags still hold the book |
| Block | Resolves it and holds the book (`blocked`). An approved book goes back to `review` | Holds the book (`blocked`) |
| Request a change | Keeps it open. The family's release check lists the field and page (`changesRequested`), never the category | Not offered |
| Escalate | Keeps it open for a second reviewer | Only for a child-safety `needs_review` hold the retention job set: the escalating reviewer becomes the first of the two |

**Who may clear an item as fine** lives in one place, `packages/db/src/access/reviewRules.ts`, and every path calls it: approving a flag, blocking (the hold it leaves), the retention backstop (the hold it leaves), lifting a hold and escalating one. An item needs two reviewers when a child-safety flag or an escalated flag is behind it. It then has a first reviewer (who escalated the flag, blocked it, or escalated the backstop's hold), and only someone else may clear it. A table-driven test in `staffReview.authz.test.ts` runs every path against every provenance and checks the result against those functions.

Child-safety categories (possible abuse disclosure, grooming, sexual content, self-harm):

- never go back to the family as a change request: that could tip off an abuser;
- can be closed as fine only after an escalation, by a reviewer other than the one who escalated it (the protocol's "second reviewer"). Any escalated flag needs that second reviewer. Blocking needs no second reviewer;
- a block from one of them marks the book's hold for two reviewers (`book.review_hold_two_reviewers`, with the first blocker in `review_hold_by`; a block of any escalated flag does the same). Only a different reviewer can lift it, and blocking again doesn't reset that. A child-safety block on a book someone else already blocked for another reason makes the safety reviewer the setter;
- if the retention backstop deletes one unreviewed, its `needs_review` hold carries the same mark: a reviewer escalates it, then a different reviewer lifts it. On a book already held for another reason, the existing hold keeps its kind but gains the mark and goes back to the job, so the same two steps apply.

Escalating doesn't put the family on legal hold. Staff set a hold separately when a report is made (SS-167, [legal-hold.md](legal-hold.md)).

### Personal information: a reviewer clears it; a parent may keep it for a private print

SS-110 made a personal-information flag clearable only by a reviewer: not even taking the words out clears it. Since SS-173 (user decision, 2026-12-14, interim, pending attorney review), the family's parent may also **keep** one, behind the grown-up PIN, for a private print only (the copy shipped to the family). The flag stays open and in this queue (marked "Parent kept it for a private print"); share links and the gallery are still held until a reviewer decides or masking exists (SS-111 item 6). The parent rule is `parentKeepRefusal` in `reviewRules.ts`: personal information on stored story text only, never a child-safety, escalated or change-requested flag, never while the book has a review hold. A reviewer's later decision overrides a keep, and a change to the field's words lapses it. The table-driven test runs the parent's path against every provenance too. See [story-text-filters.md](story-text-filters.md#keeping-personal-information-in-a-private-print-ss-173). Profanity still clears on a clean re-save.

## Audit rows are filed under no family

The family's parents may read the `audit_log` rows filed under their family (`auditLog.read`). They must never learn that a reviewer looked at or decided on their book (SS-109). So staff review rows, and any denial of a staff member, have `family_id` null, with the family in `metadata.resourceFamilyId`. Staff find them by resource. The audit log's 3-year rule (not built yet, see the `consent_records` row in the retention schedule) must key on that metadata for these rows.

## The retention backstop keeps a book held

SS-115 deletes a flag nobody resolved 24 months after it was raised. Without more, a held book would then pass the release gate. Now, in the same batch as that deletion, the book gets a `needs_review` hold (`book.review_hold`, no content). The release gate (`checkBookForRelease`, `approveBook`) refuses while it is set, and only a reviewer clears it (approve on the held book). A flag on a dropped AI output sets no hold, a `blocked` hold stays `blocked`, and a family on legal hold keeps its flags and gets no new hold. The hold goes with the book.

## Time to resolve

Each resolution (approve or block on a flag, approve on a held book) records one data point in the `SAFETY_METRICS` Analytics Engine dataset: the item, source, category, decision and milliseconds to resolve. No IDs. See [observability.md](observability.md#safety-metrics-time-to-resolve-flags-ss-110).

## Data and retention

| Data | Where | Kept |
|---|---|---|
| A flag's decision, who escalated it, when | `moderation_flag.decision`, `escalated_by`, `escalated_at`, `decided_at` (migration 0016) | With the flag: the `moderation_flags` row of the retention schedule |
| A parent's keep for a private print (SS-173) | `moderation_flag.kept_for_print_by`, `kept_for_print_at`, `kept_for_print_revision` (migration 0018) | With the flag |
| A book's review hold | `book.review_hold`, `review_hold_at`, `review_hold_by` (a staff ID or `job:retention`), `review_hold_two_reviewers` | With the book |
| Views and decisions | `audit_log` (IDs, codes, times) | The `consent_records` row: while the account exists, plus 3 years |
| Time to resolve | Analytics Engine, no IDs | Analytics Engine's own retention (no personal data) |

## Files

| Path | What |
|---|---|
| `packages/db/src/access/staffReview.ts` | The queue, the views and the decisions |
| `packages/db/src/access/releaseGate.ts`, `retention/purge.ts` | The gate's hold check and the backstop |
| `packages/observability/src/reviewMetrics.ts` | The time-to-resolve data point |
| `apps/web/app/(admin)/`, `apps/web/lib/staff/` | The layout, the queue and item pages, the decision action, `currentStaff()` |

Tests: the policy matrix rows, `packages/db/test/access/staffReview.authz.test.ts` (allowed, denied, cross-family, audited views, every decision, the second-reviewer rule, the backstop end to end), `packages/observability/test/reviewMetrics.test.ts`, and the route tests under `apps/web/app/(admin)/` and `apps/web/lib/staff/`.

## Design

No mockup board covers the admin surface (the SS-16 epic has no Design reference). The pages follow the Foundations board: parent density (44–48 px targets), teal actions, labels in words, not colour alone.
