# Parent privacy dashboard (SS-66)

COPPA §312.6 gives a parent the right to review the information held about their child, to have it deleted, and to refuse its further use. The dashboard at `/settings/privacy` ("Your data" on the Settings mockup board) is where they do that. It is linked from `/family` as "Your children’s data".

## What it shows

One card per child, from `getChildDataOverview` (`packages/db/src/access/childData.ts`):

| Section | What | Source |
|---|---|---|
| Profile | Nickname, age band, that the avatar is a preset picture, that the PIN is stored only as a hash, the AI level | `child_profile` (never `pin_hash`) |
| Books | Each book the child contributes to: title, status, last change, how many pages they're credited on | `book`, `contributor`, `page` |
| Drawings and files | Each file the child made: kind, date, whether the upload finished | `asset` (`created_by_child_profile_id`) |
| AI help log | Empty, with a note that no AI helper exists yet | `aiUse: { built: false }`; the AI tickets (SS-82) fill it with feature, page, model and time, never content |

A section a later ticket fills in is a `PlannedSection` (`built`, `entries`): set `built: true` and load the entries in `childView`. New kinds of child data (narration, share links, gallery requests) get their own section the same way, so the dashboard keeps showing everything held.

Looking needs no grown-up PIN (`childData.review`, parent of the family only), and stays open after consent is withdrawn.

## Deleting a child

"Delete Pip’s profile" (with a confirmation box) calls `deleteChildProfileAction` → `deleteChildProfile`. It needs the grown-up PIN (`childProfile.delete`, SS-65 gate) and works without VPC, so a parent can always delete.

| Goes | Stays |
|---|---|
| The profile, its contributor rows, consents, sign-in attempts and kid-mode sign-ins (cascade) | The parent account, other children, consent records and the audit log (retention schedule: consent records are kept) |
| Every page the child is credited on (writer or illustrator) | Books shared with others, without the child's pages; their credits regenerate from the remaining pages |
| Books only this child worked on, with everything in them | Orders (parent data); `order_item.book_id` becomes null |
| Every file the child made, and the files on the deleted pages and books, **including the R2 objects** | |

One D1 batch writes the `child_profile.deleted` audit row (IDs and counts only: pages, books, files), queues the R2 keys in `media_deletion`, and deletes the rows. Each statement selects its rows in SQL when the batch runs, so a page added between the check and the batch goes too. The request then deletes the R2 objects. If R2 fails, the rows are still gone and the keys stay queued: the nightly retention sweep deletes them (`deleted-media` rule, below). The action logs counts only (`privacy.child_deleted`, a warning when files are pending).

## Revoking consent per purpose

The dashboard shows the same separate-consent toggles as `/settings/consent` (SS-62), behind the grown-up PIN. Turning one off writes a `revoked` consent row and a `consent.revoked` audit row, and the policy refuses that purpose's actions from the next request (`decide`, [consent.md](consent.md#separate-consent-toggles-ss-62)). The toggles come back to the page they were changed on (`returnTo`, from a fixed list). Withdrawing VPC altogether stays on `/settings/consent`.

## The media deletion queue

`media_deletion` holds R2 keys waiting to be deleted: the key (a prefix and a random UUID), the request that queued it and when. No family, child or content. The nightly retention sweep (`workers/jobs`, 08:17 UTC) runs the `deleted-media` rule as the **retention system actor**, which the policy allows `media.purge` and nothing else. It deletes every queued object, oldest first, then its row. Any R2 or D1 error fails the rule, so the sweep retries and, after its last retry, dead-letters and alerts (`retention.rule.failed`, `job.dead_lettered`; [background-jobs.md](background-jobs.md)).

An upload still in flight when its asset is deleted can write its object after the purge ran. So when an upload's final update finds its row gone, it queues its own key and deletes the object (`writeSignedMedia`); if R2 fails there, the nightly sweep deletes it.

## Timeframe

| Where | Gone |
|---|---|
| The app and D1 | At once |
| R2 | In the same request, or by the next nightly sweep |
| Backups (D1 Time Travel and nightly exports) | Within 30 days, as they roll off ([backups.md](backups.md)). A restore re-applies deletions: replay the `child_profile.deleted` audit rows made since the restore point |

The posted target for deletion requests is 30 days, aiming for 7 (interim legal positions, SS-115). **[ATTORNEY]**

## Tests

- Policy: `childData.review`, `childProfile.delete` (now behind the PIN) and `media.purge` rows and the `retention` subject column in `packages/policy/test/exhaustive.authz.test.ts`, cases in `matrix.authz.test.ts`.
- Data access: `packages/db/test/access/childData.authz.test.ts` (local D1 and R2: allowed, denied, cross-family, after a withdrawal, an R2 outage and the nightly purge).
- Jobs: `workers/jobs/src/handlers/retention.authz.test.ts`.
- Routes: `app/(parent)/settings/privacy/page.authz.test.tsx`, `lib/privacy/actions.authz.test.ts`; E2E: `e2e/privacy.spec.ts`.
