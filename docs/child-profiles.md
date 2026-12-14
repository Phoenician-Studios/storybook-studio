# Child profiles

A child profile is a child creator under a parent's family account (product plan §2). This page covers creating one (SS-63). Child sign-in with the PIN or picture password comes with SS-64, AI-level enforcement with SS-82, and the parent's review and delete screen with SS-66.

## What a profile holds

| Field | What | Notes |
|---|---|---|
| `nickname` | A first name or nickname | 1–30 characters. Letters only, with spaces, hyphens, apostrophes and full stops between them, so an email address, phone number or link can't be stored. |
| `age_band` | `5-8` or `9-12` | Sets the mode: **Junior** (5–8) or **Explorer** (9–12). Product plan §1. |
| `avatar` | A preset avatar key, for example `avatar-owl` | One of `childAvatars` in `packages/db/src/access/childProfiles.ts`. Never a photo or an upload. |
| `pin_hash` | The hash of the child's 4-digit PIN | PBKDF2-SHA256, 100,000 iterations, a random 16-byte salt (`packages/db/src/access/childPin.ts`). The PIN is hashed in the data-access layer and is never stored, returned or logged. |
| `ai_level` | `off`, `light` or `full` | The parent's setting, not data about the child. Chosen at creation, with nothing pre-selected. The column defaults to `off`. SS-82 enforces it on every AI endpoint. |

Nothing else: no email, password, birthday, surname, school, photo or location (CLAUDE.md, product plan §6). `packages/db/test/schema.test.ts` fails if a column is added.

## Creating a profile

- **Screen:** `/family/children` (`apps/web/app/(parent)/family/children/page.tsx`) lists the family's children with their mode and AI level, and has the add form. Without VPC it shows no form, only a link to the consent step.
- **Server action:** `createChildProfileAction` (`apps/web/lib/children/actions.ts`) takes the actor and family from the verified session, never from the form. It reads only the known fields and validates them with zod.
- **Data access:** `createChildProfile` (`packages/db/src/access/childProfiles.ts`):
  1. `authorize("childProfile.create")`: parent-only, own family, and VPC on record (`childDataActions`).
  2. Validates every field again and hashes the PIN.
  3. Inserts the profile and an `audit_log` row (`child_profile.created`, IDs and the AI level only) in one batch. Each insert re-checks VPC in SQL when the batch runs, so a withdrawal that lands after step 1 still stops the write.

## Isolation

Every read and write goes through the policy layer. A parent sees and creates only their own family's children; a child reads only their own profile; co-authors and other families get nothing. Tests: `packages/db/test/access/access.authz.test.ts` (allowed, denied, cross-family and the VPC race), the route and action tests next to the page and the action, and `apps/web/e2e/children.spec.ts`.

## Retention and deletion

- A child profile is deleted with its family (`ON DELETE CASCADE`), and its consent rows, contributor rows and assets cascade from it.
- Deleting one child's profile from the parent dashboard comes with SS-66; the retention jobs (SS-115) delete the R2 objects too.
- A profile has no R2 objects of its own: the avatar is a preset key.
- `audit_log` rows keep their IDs when the family is deleted, with `family_id` set to null. They hold no child content.

## Migration note

`0003_add_child_ai_level.sql` is hand-written as `ALTER TABLE … ADD COLUMN` with a column CHECK. drizzle-kit generated a table rebuild, but D1 ignores `PRAGMA foreign_keys=OFF`, so dropping `child_profile` would cascade-delete every row that points at a child.
