# Child profiles

A child profile is a child creator under a parent's family account (product plan §2). This page covers creating one (SS-63) and signing in with the PIN or picture password (SS-64). Leaving kid mode and changing a child's AI level use the grown-up PIN (SS-65, [auth.md](auth.md#grown-up-pin-ss-65)), AI-level enforcement on every AI endpoint is SS-82 ([ai-gateway.md](ai-gateway.md)), and the parent's review and delete screen with SS-66 ([privacy-dashboard.md](privacy-dashboard.md)).

## What a profile holds

| Field | What | Notes |
|---|---|---|
| `nickname` | A first name or nickname | 1–30 characters. Letters only, with spaces, hyphens, apostrophes and full stops between them, so an email address, phone number or link can't be stored. |
| `age_band` | `5-8` or `9-12` | Sets the mode: **Junior** (5–8) or **Explorer** (9–12). Product plan §1. |
| `avatar` | A preset avatar key, for example `avatar-owl` | One of `childAvatars` in `packages/db/src/access/childProfiles.ts`. Never a photo or an upload. |
| `pin_hash` | The hash of the child's 4-digit PIN | PBKDF2-SHA256, 100,000 iterations, a random 16-byte salt (`packages/db/src/access/childPin.ts`). The PIN is hashed in the data-access layer and is never stored, returned or logged. |
| `ai_level` | `off`, `light` or `full` | The parent's setting, not data about the child. New children start at `off` in both age modes (`defaultAiLevelByMode`, product plan §10 Q2, decided 2026-12-14, SS-174): the add form pre-selects Off, and a profile created without a level gets Off on the server. The parent can pick Light or Full at creation instead. The column defaults to `off`. Changed later on the child's details page (`/family/children/<id>`, SS-232) behind the grown-up PIN (`setChildAiLevel`, SS-65; the audit row keeps the new and previous level). Enforced on the server on every AI call (SS-82): Off makes no model call at all, and in a book a child is part of everyone is held to the lowest level of the children in it. Full is included for every family: no level has a plan or payment check. |

Nothing else: no email, password, birthday, surname, school, photo or location (CLAUDE.md, product plan §6). `packages/db/test/schema.test.ts` fails if a column is added.

## Creating a profile

- **Screen:** `/family/children` (`apps/web/app/(parent)/family/children/page.tsx`) lists the family's children with their mode and AI level, and has the add form. Without VPC it shows no form, only a link to the consent step.
- **Child details (SS-232):** each child links to `/family/children/<id>`, with their profile and their AI level. Only the family's own parent can open it (`getChildProfile`); any other child is "not found". Changing the level needs the grown-up PIN. The page works without VPC, so AI can always be turned off.
- **Closed section (SS-225):** "Add a child" starts closed. The server opens it when the parent was sent to it: `?open=add` (the bookshelf's link and the PIN gate use it), or an error message. With no children yet, "Add a child" is open.
- **AI levels on the screen (SS-220):** the add form and the child details page spell out what a level includes and leaves out (`AiLevelDetails`, from `lib/children/aiHelp.ts`). Each AI helper's level comes from `aiFeatureSpecs`, the table the server enforces, and a test fails if a new helper isn't described. Character Keeper and the animated flipbook aren't built, so they are named only as "not available yet". While the family's "AI helpers" consent is off, the page says that no helper runs until it is on.
- **Server action:** `createChildProfileAction` (`apps/web/lib/children/actions.ts`) takes the actor and family from the verified session, never from the form. It reads only the known fields and validates them with zod.
- **Data access:** `createChildProfile` (`packages/db/src/access/childProfiles.ts`):
  1. `authorize("childProfile.create")`: parent-only, own family, VPC on record (`childDataActions`) and the grown-up PIN entered (SS-65).
  2. Validates every field again (the PIN must differ from the family's grown-up PIN, SS-65) and hashes the PIN.
  3. Inserts the profile and an `audit_log` row (`child_profile.created`, IDs and the AI level only) in one batch. Each insert re-checks VPC in SQL when the batch runs, so a withdrawal that lands after step 1 still stops the write.

## Signing in (SS-64)

Children have no email, password or account of their own. They sign in under the parent's session on that device, in **kid mode**.

| Step | What happens | Where |
|---|---|---|
| 1. The parent starts kid mode | "Start kid mode" on `/family` (or `/kids`). Adds a `child_session` row for this parent session. From then on `currentParent()` returns null on this device, so the parent area, checkout and sharing are closed. The auth API answers only sign-out | `startKidModeAction`, `startKidMode` |
| 2. The child picks themselves | `/kids` lists the family's children (nickname and avatar only), only in kid mode and after VPC | `listKidModeProfiles` (`childProfile.list` as the parent session) |
| 3. The child taps 4 pictures | Each picture is one digit of the PIN (1 Sun, 2 Tree, 3 Heart, 4 Fish, 5 Moon, 6 Star, 7 Boat, 8 Apple, 9 Flower, 0 Cloud), so the picture password and the PIN are the same secret and the same `pin_hash`. Explorer children see the digits too | `components/kids/PicturePad.tsx`, `lib/kids/pictures.ts` |
| 4. The server checks it | `authorize("childProfile.signIn")` with the parent session as the actor (own family, VPC), the rate limit, then `verifyChildPin`. On success the child is signed in on this session and an `audit_log` row (`child_session.started`, IDs only) is written | `signInChild` |
| 5. The child uses the app | `currentChild()` gives the child actor; every read and write goes through the policy, which never lets a child manage the family, buy, share, publish, invite or message | `/kids/home` |
| 6. "All done" | Back to the picker. Kid mode stays on | `switchChildAction`, `endChildSession` |
| 7. "I'm a grown-up" | Asks for the grown-up PIN (SS-65). The right PIN ends kid mode on this device and opens the approval gate; wrong PINs are rate-limited with a lockout. Signing out (then the password) always works too | `/kids/grown-up`, `exitKidMode` |

Kid mode is per session (per device): the parent's other devices stay signed in as the parent. Parents start kid mode only once they have a grown-up PIN, so they can leave it again.

### Rate limit

At most **5 attempts per child in 15 minutes** (`maxSignInAttempts`, `signInWindowMs`). Each attempt is recorded in `child_sign_in_attempt` *before* the PIN is checked and then counted, so parallel guesses can't get past the limit. Over the limit the PIN isn't checked at all, the child sees "Let's take a little break", and one `child_sign_in.rate_limited` audit row is written. Refused attempts don't count, so waiting out the window always works. A right PIN clears the child's attempts.

### What is stored

| Table | Holds | Deleted |
|---|---|---|
| `child_session` | Session ID, family ID, the signed-in child's ID (or none), when they signed in | When the parent signs out or the session is deleted, and with the family |
| `child_sign_in_attempt` | Child ID and time of each attempt. No PIN, no IP address, no device data | When the child signs in, once older than 15 minutes (pruned on every sign-in attempt), and with the profile |

The PIN is never stored, logged or returned: only the PBKDF2 hash in `child_profile.pin_hash`.

## Isolation

Every read and write goes through the policy layer. A parent sees and creates only their own family's children; a child reads only their own profile; co-authors and other families get nothing. Tests: `packages/db/test/access/access.authz.test.ts` (allowed, denied, cross-family and the VPC race), `packages/db/test/access/kidMode.authz.test.ts` (kid mode, sign-in, the rate limit, cross-family), the route and action tests next to the pages and actions, and `apps/web/e2e/children.spec.ts` and `kid-sign-in.spec.ts`.

## Retention and deletion

- A child profile is deleted with its family (`ON DELETE CASCADE`), and its consent rows, contributor rows and assets cascade from it.
- The parent deletes one child's profile on the privacy dashboard (SS-66, behind the grown-up PIN): their pages, the books only they worked on and their files go too, R2 objects included. See [privacy-dashboard.md](privacy-dashboard.md).
- A profile has no R2 objects of its own: the avatar is a preset key.
- `audit_log` rows keep their IDs when the family is deleted, with `family_id` set to null. They hold no child content.

## Migration note

`0003_add_child_ai_level.sql` is hand-written as `ALTER TABLE … ADD COLUMN` with a column CHECK. drizzle-kit generated a table rebuild, but D1 ignores `PRAGMA foreign_keys=OFF`, so dropping `child_profile` would cascade-delete every row that points at a child.
