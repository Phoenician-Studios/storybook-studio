# packages/db/CLAUDE.md

The D1 (SQLite) schema, written with Drizzle ORM, its SQL migrations, and the data-access modules: the only code allowed to query D1. The root `CLAUDE.md` rules apply here in full.

## Layout

| Path | What |
|---|---|
| `src/schema/enums.ts` | Allowed values for every enum column |
| `src/schema/columns.ts` | Shared column builders (`id`, timestamps) and `oneOf` for enum CHECK constraints |
| `src/schema/family.ts` | `family`, `parent_user`, `child_profile`, `address` |
| `src/schema/book.ts` | `book`, `asset`, `contributor`, `story_plan`, `page`, `cover`, `theme`, `version` |
| `src/schema/commerce.ts` | `orders`, `order_item`, `print_job` |
| `src/schema/auth.ts` | `auth_session`, `auth_account`, `auth_verification`: Better Auth's tables for parent sign-in (SS-60). Its `user` model is `parent_user` |
| `src/schema/kidMode.ts` | `child_session` (kid mode on a parent session) and `child_sign_in_attempt` (the PIN rate limit), SS-64. IDs and times only |
| `src/schema/grownUpPin.ts` | `grown_up_unlock` (the approval gate open on one session) and `grown_up_attempt` (the PIN and password rate limit), SS-65. IDs and times only |
| `src/schema/safety.ts` | `moderation_flag`, `consent_record`, `audit_log` |
| `src/schema/aiQuota.ts` | `ai_quota_window`: per-family and per-child AI rate-limit windows (SS-34). IDs, times and counts only |
| `src/schema/aiUse.ts` | `ai_use_log`: the per-book AI-use log (SS-82). Feature, page, provider, model, time and who (parent, or which child); never content. Cascades from the page, the book, the child and the family |
| `src/schema/aiVersion.ts` | `ai_version`: AI versions of a page's picture (SS-86), next to the child's original (never over it), with provenance and which one is chosen. The AI image is a book `asset`. See [docs/ai-gateway.md](../../docs/ai-gateway.md#ai-versions-labels-undo-and-the-credit-ss-86) |
| `src/schema/legalHold.ts` | `legal_hold` (a family's holds: reason code, who set it, expiry, how it ended; one active per family and code) and `legal_hold_event` (the audit trail of every change), SS-167. Codes, IDs and dates only; apart from `audit_log`, which parents may read |
| `src/schema/retention.ts` | `media_deletion`: R2 keys waiting to be deleted, `withdrawal_deletion`: a family's child data scheduled for deletion 30 days after a consent withdrawal (SS-66), `retention_warning`: the outbox of warnings before a draft or inactivity deletion (SS-115), and `account_deletion`: a parent's whole-account deletion request, pending until it ran, then the mark of a closed account (SS-165). IDs and times only |
| `src/access/` | Data-access modules (`@storybook-studio/db/access`). Each function loads what the policy needs, calls `authorize()` and only then reads or writes |
| `src/access/authorize.ts` | Calls `decide` from `@storybook-studio/policy`; on a denial (or a missing resource) writes an `audit_log` row and throws `AccessDeniedError` |
| `src/access/loaders.ts` | Builds policy resources from rows: family consents (latest row per purpose), book contributors, page credits, staff-review state |
| `src/access/auth/` | Parent sign-up and sign-in (SS-60): Better Auth on D1, Turnstile, email verification, and `getParentActor` (session to policy actor). See [docs/auth.md](../../docs/auth.md) |
| `src/access/consent/` | Verifiable parental consent (SS-61): status and history, recording VPC after a pluggable `VpcVerifier` confirms the parent, revocation, and the separate-consent toggles (SS-62, `setSeparateConsent`), each with an `audit_log` row. See [docs/consent.md](../../docs/consent.md) |
| `src/access/childProfiles.ts`, `src/access/childPin.ts` | Child profiles (SS-63): create (after VPC, re-checked in the write), list and read, the preset avatars, and PIN hashing. See [docs/child-profiles.md](../../docs/child-profiles.md) |
| `src/access/kidMode.ts`, `src/access/auth/session.ts` | Kid mode (SS-64): `startKidMode`, `getChildActor`, `getKidModeState` and `endChildSession` (session layer, own session row only), and `listKidModeProfiles` and `signInChild` (through `authorize()`, rate-limited). `getParentActor` returns null in kid mode. See [docs/child-profiles.md](../../docs/child-profiles.md) |
| `src/access/grownUpPin.ts` | The grown-up PIN (SS-65): `setGrownUpPin` (with the account password), `unlockGrownUpGate`, `lockGrownUpGate`, `exitKidMode`, `getGrownUpPinStatus`, through `authorize()`, rate-limited with a lockout. `getParentActor` sets `grownUpPinVerified` from the session's unlock. See [docs/auth.md](../../docs/auth.md#grown-up-pin-ss-65) |
| `src/access/media/` | R2 media (SS-32): object keys, signed URL tokens, issuing URLs (after `authorize()`) and redeeming them. See [docs/media-storage.md](../../docs/media-storage.md) |
| `src/access/childData.ts` | The privacy dashboard (SS-66): `getChildDataOverview` (each child's profile, books, files, AI log) and `deleteChildProfile` (with their pages, own books and files, R2 objects included). See [docs/privacy-dashboard.md](../../docs/privacy-dashboard.md) |
| `src/access/accountDeletion.ts` | Deleting the whole family account (SS-165): `deleteFamilyAccount` (session, `family.delete` with the grown-up PIN, the account password, then one batch that reuses `childDeletionStatements` and queues every R2 key), `resumeAccountDeletions` (the nightly rule: requests a legal hold or a failure left pending) and `purgeClosedAccounts` (what a closed account kept, once its periods end). See [docs/privacy-dashboard.md](../../docs/privacy-dashboard.md#deleting-the-whole-account-ss-165) |
| `src/access/childDeletion.ts` | The statements that delete one child with everything linked to it, shared by the parent's deletion and the withdrawal deletion, and the legal-hold check (`DeletionOnHoldError`) |
| `src/access/withdrawal.ts` | The deletion after a consent withdrawal (SS-66): scheduling and cancelling (in the consent batches), `sendWithdrawalReminders` and `purgeWithdrawnChildData` (the retention job). See [docs/privacy-dashboard.md](../../docs/privacy-dashboard.md#deletion-after-consent-is-withdrawn) |
| `src/access/media/purge.ts` | The media deletion queue (SS-66): `queueAssetMedia` (in the deleting batch), `purgeQueuedMedia` (straight after it) and `purgeDeletedMedia` (the nightly retention rule, `media.purge`) |
| `src/access/aiQuota.ts` | AI rate limits (SS-34): `consumeAiQuota` (`aiQuota.consume` on the page; atomic conditional upsert per window) and `purgeExpiredAiQuota` (the nightly retention rule). See [docs/ai-gateway.md](../../docs/ai-gateway.md#rate-limits-d1) |
| `src/access/aiAccess.ts` | The per-child AI level read path (SS-36, SS-82): `getAiLevelForPage` (`aiAccess.read` on the page), the lowest level of the acting child, the children credited on the page and the book's child contributors, with the scope (family, book, acting child); anything missing counts as Off. See [docs/feature-flags.md](../../docs/feature-flags.md) |
| `src/access/aiModeration.ts` | Moderation flags on AI output (SS-159): `recordAiModerationFlag` (`aiModeration.flag` on the page), written by the AI client when moderation drops an output. Category, AI feature, page and time; never content. Read by the admin review queue (SS-110) |
| `src/access/storyText.ts` | Story-text filters (SS-106): `scanStoryText` (the shared `@storybook-studio/text-scan` checks at medium severity and above), the flag statements every save puts in its batch (`storyText.flag` on the book; one open flag per field and category; profanity clears on a clean re-save, personal information only by a reviewer, SS-110, or a parent's keep for a private print, SS-173, which a change to the field's words lapses), and `screenSuggestionText`. Never stores or logs the text. See [docs/story-text-filters.md](../../docs/story-text-filters.md) |
| `src/access/pageDrawing.ts` | `setPageDrawing` (SS-73): puts an uploaded drawing PNG (a ready `drawing` asset of the same book, on no other page) on the page as `page.update`. The drawing it replaces is deleted with its R2 object in the same batch, unless the family is on legal hold or another page points at it |
| `src/access/dataExport/` | The download ZIP (SS-166): `createChildDataArchive` (`childData.export`, grown-up PIN: the JSON plus each child's drawings and recordings, streamed from R2 into R2 under `export/`, size-limited), `readDataExport` (the signed `export` token plus the session; deletes the ZIP once every byte is sent), `purgeDataExports` (`retention.purgeDataExports`, the nightly rule) and `dataExportDeletionStatements` (in every deletion of the family's child data). `zip.ts` is the streaming ZIP writer. Schema in `src/schema/dataExport.ts`. See [docs/privacy-dashboard.md](../../docs/privacy-dashboard.md#with-the-drawings-and-recordings-the-zip-ss-166) |
| `src/access/storyPlans.ts` | Story plans (SS-67): `getStoryPlan` (`book.read`) and `saveStoryPlan` (`book.update`; one plan per book, answers kept exactly as entered, marks the book edited). Planning notes are never printed or shared, so they aren't in the story-text filter. In the parent's download (`exportChildData`); deleted with the book |
| `src/access/pages.ts` | Pages: `listPages` (`book.read`), `updatePageText` (`page.update`, scanned by the story-text filter, SS-106) and `createOutlinePages` (SS-70, `page.create`): a book's 12, 16 or 24 empty story pages, once, credited to whoever made the outline, and the plan's `page_count`. The outline's notes are worked out in the app, never stored |
| `src/access/cover.ts` | `updateCoverText` (SS-106): the cover title, back-cover blurb and dedication, saved as written and scanned in the same batch (`book.update`) |
| `src/access/releaseGate.ts` | The print and publish gate (SS-106): `checkBookForRelease` (authorized as the release action, re-scans every text, clears only with no open flag except AI output and no review hold, SS-110; for `book.approve`, the private-print release, a flag the parent kept doesn't count, SS-173) and `approveBook` (`book.approve`, grown-up PIN). Share links, the gallery and checkout call `checkBookForRelease` before they act |
| `src/access/aiUse.ts` | The per-book AI-use log (SS-82): `recordAiUse` (`aiUse.record` on the page), written by the AI client before it releases an output. Read by the privacy dashboard and export (`childData.ts`) |
| `src/access/aiVersions.ts` | AI versions (SS-86): `saveAiVersion` (only from the page's current original and a logged AI call, never chosen), `listAiVersions`, `chooseAiVersion`, `keepOriginalDrawing` (the one-tap undo, open without ai_features), and `getBookAiState` (per page: AI used, picture shown; for the book: the "polished with AI helpers" credit, from Story Coach and word-helper use in the AI-use log and from a chosen Magic Polish version, SS-172). The nightly rule is `purgeIdleAiVersions` in `src/access/retention/aiVersions.ts` |
| `src/access/retention/` | The retention schedule's jobs (SS-115): `recordRetentionWarnings` and `sendRetentionWarningEmails` (the outbox), `purgeUntouchedDrafts`, `purgeInactiveAccounts`, `purgeRawUploads`, `purgeNarrationOff`, `purgeResolvedModerationFlags`, `purgeExpiredSessions`, `checkDeletionWindow`, all as the retention job; and the parent dashboard's `listRetentionNotices` and `keepDraft`. Periods come from `retentionPeriods` (packages/policy). See [docs/retention.md](../../docs/retention.md) |
| `src/access/keepForPrivatePrint.ts` | A parent keeping a personal-information flag for a private print (SS-173): `keepForPrivatePrint` (`storyText.keepForPrivatePrint`, grown-up PIN), tied to the field's text revision, audited in the same batch with no text. The flag stays open; only `book.approve` lets a kept flag through. See [docs/story-text-filters.md](../../docs/story-text-filters.md#keeping-personal-information-in-a-private-print-ss-173) |
| `src/access/reviewRules.ts` | The second-reviewer rule (SS-110): who may clear a flag or lift a hold, and the hold a block or the backstop leaves; and the parent's keep rule (SS-173, `parentKeepRefusal`, `parentKeepCounts`). Pure functions; every review path calls them, and a table-driven test checks the SQL paths agree |
| `src/access/printRender.ts` | Print rendering (SS-97), for the print job (`printJob.render`): `startPrintRender` (re-checks the render gate in the UPDATE that claims the job: approved, no holding flag, no review or legal hold; loads pages, the shown picture and its AI label, cover, authors by nickname and age band), `savePrintRender` (stores both PDFs as `print_pdf` assets, re-checking the gate in the same write) and `recordPrintPreflightFailure`. The nightly rule is `purgeExpiredPrintFiles` in `src/access/retention/printFiles.ts` |
| `src/access/staffReview.ts` | The staff review queue (SS-110): `listReviewQueue` (`staffQueue.review`), `viewReviewText`, `viewReviewPage`, `issueReviewPictureUrl` (`staffReview.viewContext`, each view audited) and `decideReviewItem` (`staffReview.decide`: approve, block, request a change, escalate, with a reason code, audited in the same batch). Staff audit rows are filed with `family_id` null. See [docs/staff-review.md](../../docs/staff-review.md) |
| `src/access/legalHold.ts` | Legal holds (SS-167): `setLegalHold`, `clearLegalHold`, `getFamilyLegalHolds`, `listActiveLegalHolds` (staff only) and `expireLegalHolds`, `purgeLegalHoldRecords` (the retention job). Each change is one batch: the hold, its event and `family.legal_hold`, recomputed from the active holds. See [docs/legal-hold.md](../../docs/legal-hold.md) |
| `scripts/legal-hold/` | The staff legal-hold CLI (`npm run legal-hold`, SS-167): runs the functions above as a staff actor against a chosen environment's D1. Until staff sign-in exists (SS-171), the only way to set or clear a hold |
| `scripts/legal-hold/` | The staff legal-hold CLI (`npm run legal-hold`, SS-167): runs the functions above as a staff actor against a chosen environment's D1; `--staff` must be an active staff account (SS-171). Until the admin UI (SS-110) does it, the only way to set or clear a hold |
| `src/schema/staff.ts` | Staff sign-in (SS-171): `staff_user`, `staff_auth_session`, `staff_auth_account`, `staff_auth_verification`, `staff_two_factor`, `staff_enrollment`, `staff_auth_event`. Better Auth's tables for the staff instance, apart from the parent ones; no foreign key to or from any family table (a test checks) |
| `src/access/staffAuth/` | Staff sign-in (SS-171): the staff Better Auth instance (own secret, cookie, tables; TOTP required, Turnstile, lockout, audit), `getStaffActor` and `getStaffSession` (session to `AdminActor`), enrollment, the operator account functions and hashed recovery codes. See [docs/staff-auth.md](../../docs/staff-auth.md) |
| `src/access/retention/staffAuth.ts` | `purgeStaffAuthRecords` (`retention.purgeStaffAuth`): the nightly rule for the internal staff schedule |
| `scripts/staff-account/`, `scripts/shared/d1.ts` | The staff-account operator CLI (`npm run staff-account`, SS-171), the only way to create a staff account; and the D1 connection both CLIs share |
| `src/access/backups/` | Nightly D1 export (SS-35): the export API client, storing the dump in the backups bucket and pruning after 30 days, after `authorize("database.backup")`. See [docs/backups.md](../../docs/backups.md) |
| `scripts/order-dump.mjs`, `scripts/restore-drill.mjs` | Restore helpers: reorder an export for an empty database, and the CI restore drill (`npm run db:restore-drill`) |
| `migrations/` | SQL migrations generated by drizzle-kit, applied by Wrangler. `meta/` is drizzle-kit's snapshot; commit it too |
| `test/` | Schema tests: migrations applied to a fresh SQLite database (`node:sqlite`) |
| `test/access/` | Authorization tests for every data-access function, on a fresh in-memory local D1 (Wrangler's `getPlatformProxy`, `persist: false`) |
| `wrangler.jsonc` | **Local only**: a D1 binding so Wrangler can apply migrations to a local D1, and local R2 bindings for the media and backup tests |

## Data-access rules

- **Better Auth is the one exception to "authorize first".** It runs before there is an actor (sign-up, sign-in), so it can't call `can()`. It lives only in `src/access/auth/`, touches only `parent_user`, the `auth_*` tables and the new family row at sign-up, and its tests are in `test/access/auth.authz.test.ts`. Everything else gets the actor from `getParentActor` and goes through `authorize()`.
- **Staff sign-in is the same exception, for staff (SS-171).** The staff Better Auth instance, enrollment and the operator account functions run before any staff actor exists. They live only in `src/access/staffAuth/`, touch only the `staff_*` tables, and are tested in `test/access/staffAuth.authz.test.ts`. They never read or write a family table, and parent auth never reads a staff table.
- **Only `src/access/` queries D1.** Route handlers, server actions, Durable Objects and queue consumers call its functions. The ESLint boundary from `@storybook-studio/policy/eslint` blocks importing `@storybook-studio/db/schema`, Drizzle or the bindings in app code.
- **Authorize before touching the row the actor asked for.** Load the policy resource, call `authorize(ctx, action, resource, target)`, then query. Pass `null` when the resource doesn't exist so a missing row and someone else's row look the same.
- **Return views, not rows.** Leave out secrets and anything the caller doesn't need (for example `child_profile.pin_hash`).
- Denial audit rows hold IDs, the attempted action and the reason only.
- D1 has no interactive transactions: use `db.batch([...])` for writes that must land together.
- **Media goes through signed URLs only.** Only `src/access/media/issue.ts` mints tokens, and only after `authorize()`. Object keys are a prefix and a random UUID: never put IDs, names or file names in a key.
- Every new function gets allowed, denied and cross-family tests in `test/access/` (`*.authz.test.ts`). CI fails if an async function exported from `src/access/index.ts` isn't called in one of them (`npm run check:authz-coverage`).

## Migration rules

- **Never edit a migration that has been merged.** Change `src/schema`, then run `npm run db:generate` and commit the new migration and the updated `migrations/meta/`.
- One migration per PR where possible, with a name that says what it does: `npx drizzle-kit generate --name add_child_ai_level`.
- CI fails if the schema and migrations drift (`npm run db:check`) or if a migration doesn't apply to a local D1 (`npm run db:migrate:local`).
- SQLite can't alter most constraints in place, so drizzle-kit may rebuild a table (create new, copy, drop, rename). Read the generated SQL before committing. A rebuild of a table with foreign keys pointing at it needs care: check that cascades don't fire during the copy. D1 ignores `PRAGMA foreign_keys=OFF`, so dropping such a table cascades. For a new column, hand-write `ALTER TABLE … ADD COLUMN` with a column CHECK instead (as in `0003_add_child_ai_level.sql`).
- Migrations must be backwards compatible with the code that is still deployed: add first, backfill, then remove in a later PR.
- Remote runs (dev / staging / prod) use the `DB` binding in `apps/web/wrangler.jsonc` and run in CI before each deploy (`npm run db:migrate:<env>`, see [docs/environments.md](../../docs/environments.md)). The `wrangler.jsonc` here stays local only: never point it at a real database or run it with `--remote`, and never invent database IDs.

## Schema rules

- **Child profiles hold only** nickname, age band, avatar (a preset key from `childAvatars`, never a photo) and PIN hash, plus the parent's AI level (`ai_level`, SS-63), `id`, `family_id` and timestamps. A test fails if a column is added. Anything else about a child needs a product and legal decision first. The PIN is hashed in `src/access/childPin.ts`; never store or return it. See [docs/child-profiles.md](../../docs/child-profiles.md).
- **Addresses, orders and payments belong to the family and the parent**, never to a child. No table in `commerce.ts` references `child_profile`.
- **Book credits are not stored.** They're generated from page credits (`page.writer_contributor_id`, `page.illustrator_contributor_id`).
- **Consent is append-only**, one purpose per row. Never bundle purposes or update a consent row in place; insert a new `granted` or `revoked` row. Write consent rows only through `src/access/consent/`, which adds the audit row in the same batch. A VPC grant must record its method (CHECK constraint).
- **Deletion cascades from the family**, and narration and other book assets cascade from the book. Deleting a row doesn't delete the R2 object by itself: queue its key in the same batch with `queueAssetMedia`, then call `purgeQueuedMedia`; the nightly retention job deletes what is left (SS-66). `audit_log` rows keep their IDs with `family_id` set to null.
- **`family.legal_hold` blocks every deletion** of the family's data (SS-66). Any new deleting statement checks it in SQL (`notOnLegalHold`), and the parent is never told why. It is derived from the active `legal_hold` rows (SS-167): change it only through `src/access/legalHold.ts`.
- **No child content or personal information in `audit_log.metadata` or `moderation_flag`.** Store IDs and point at the content.
- Every enum column has a CHECK constraint (`oneOf`) as well as a TypeScript type, so D1 rejects bad values too.
- IDs are random UUIDs from the app; timestamps are integer milliseconds.
- Test data is synthetic only (`example.test` emails, made-up nicknames).

## Commands (run from the repo root)

| Task | Command |
|---|---|
| Generate a migration after changing `src/schema` | `npm run db:generate` |
| Check schema and migrations are in sync | `npm run db:check` |
| Apply migrations to a local D1 | `npm run db:migrate:local` |
| Schema and data-access tests | `npm test` |
| Authorization tests only | `npm run test:authz` |
