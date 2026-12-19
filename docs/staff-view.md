# Staff view: seeing the app as a family (SS-190)

Support staff sometimes need to see what a parent or child sees: a book that won't open, a page that looks wrong, a privacy dashboard a parent is asking about. The staff view (the "god view" in the ticket) lets a signed-in admin open the app **as a family's parent, or as one of its children**, and only look.

Decisions (user, 2026-12-19):

| Question | Decision |
|---|---|
| Can a view change anything? | **No, always view-only.** Every write, AI call, approval, purchase, share, download and live-editing join is denied on the server |
| Whom can staff view? | **Parent accounts, plus their children's kid screens.** Pick a parent, then view as that parent or as one of the family's children (only once the family has VPC) |
| What is recorded? | **A reason to start, start and end, and every page viewed** (paths only, never child content). The parent is not notified. Kept **1 year** after the view ends |
| Banner? | **A fixed banner on every page of the view, with Exit.** It can't be dismissed. No time limit apart from the staff session (12 hours at most) |

## How it works

1. A staff member signs in (see [staff-auth.md](staff-auth.md)) and opens **`/admin/view-as`**.
2. They type the parent's email. The lookup is `staffView.start` on the family (staff only). An unknown email and an unverified account get the same "not found".
3. They pick "the parent" or one of the children (children are greyed out without VPC), write a reason (10 to 500 characters) and press **Start viewing**.
4. The server checks the staff session again, ends any view that session already had, records the view and sets a **view cookie**. The staff member lands on `/family` (parent) or `/kids/home` (child).
5. Every parent, editor and kid page shows the banner: "Staff view: viewing as the parent / as <nickname>. Read only." and an **Exit** button. Each page the browser shows is recorded.
6. **Exit** ends the view and deletes the cookie. The view also ends when the staff session ends (sign-out, 12 hours, `disable`, `reset-enrollment`, `remove`) or the account stops being an enrolled admin.

## Why it's safe

A view **never signs anyone in as the parent or child.** [staff-auth.md](staff-auth.md)'s rule still holds: a staff session never becomes a parent session.

- **A third cookie.** `storybook-<env>-staff-view` (`__Secure-` prefix outside local), HTTP-only, SameSite=Strict, host-only, `Path=/` (the parent and kid pages are outside `/admin`, where the staff cookie goes), no Max-Age. It holds a random 256-bit token. Only its SHA-256 is stored, in `staff_view_session`.
- **Checked on every request.** `resolveStaffView` accepts the token only while its view is open, the staff session that started it is live in `staff_auth_session`, and the account is enabled and enrolled. Otherwise it ends the view and the request has no view.
- **A marked actor.** The session layer (`currentParent`, `currentChild`, `currentKidMode` in `apps/web/lib/auth.ts`) gives the page the viewed parent or child as a policy actor with a `staffView` mark (`{ staffId, viewId }`).
- **The policy keeps it to reading.** `decide()` denies a marked actor `view_only` for every action outside `staffViewActions` (`packages/policy/src/can.ts`). Allowed actions are decided exactly as for the person, with `grownUpPinVerified` forced to false, and the consent and VPC checks run as usual. The allowlist holds reads only: family, consent, address, audit log, the privacy overview, child profiles, books, pages, suggestions, AI versions, assets, characters, orders and retention notices. It leaves out downloads (`childData.export`, `book.downloadPdf`), `aiAccess.read` (every AI endpoint asks for it first) and the parent planner.
- **The parent's own session is fenced off.** While a view is live, `getParentAuth()` throws `StaffViewActiveError`. Anything that would use the browser's parent cookie refuses: parent sign-in and sign-out, kid mode, the grown-up PIN, account deletion. The session keep-alive is off.
- **Denials don't reach the family.** A denial for a marked actor is filed in `audit_log` as a staff row (`actor_type` `staff`, the staff user ID, `family_id` null), as the staff review queue's are. The parent's audit view never shows it.
- **The staff member's other tools are unaffected.** `/admin` still runs on the staff cookie and `currentStaff()`.

Tests: `packages/policy/test/matrix.authz.test.ts` (each action: `view_only` outside the allowlist, the person's own decision inside it), the `staffView` and `staffViewChild` columns of `test/exhaustive.authz.test.ts`, `packages/db/test/access/staffView.authz.test.ts` (real staff sign-in with TOTP; lookup, start, view-only, cross-family, trail, exit, disable, sweep) and the route tests next to each layout and `apps/web/lib/staffView/`.

## What is recorded

| Table | Columns |
|---|---|
| `staff_view_session` | Staff user ID and handle, the staff session ID, the family, the parent, the child (or null), the reason, start, end, why it ended (`exit`, `replaced`, `staff_session_ended`), the token hash (cleared when the view ends) |
| `staff_view_page` | The view, the path (no query string or fragment, at most 300 characters) and when. At most 2,000 pages per view |

The reason is free text written by staff. Write what the parent asked for (for example "parent reports page 3 won't open, ticket in support inbox"), **never child content or a child's real name.**

Like the staff sign-in trail, these tables have no foreign key to any family table, so the trail outlives a deleted family account. The handle check (`handleTaken`) also looks at `staff_view_session`, so a handle isn't reused while the trail names it.

## Retention

The internal staff schedule (`staffRetentionSchedule`, [packages/policy/src/staffRetention.ts](../packages/policy/src/staffRetention.ts)) has a row `staff_view_trail`: **1 year after the view ended** (`staffViewTrailDays`). The nightly `staff-auth-records` rule (`purgeStaffAuthRecords`) first closes views whose staff session has gone (`staff_session_ended`), then deletes views, and their pages, that ended more than a year ago. Interim, pending attorney review, like the rest of that schedule.

## Known limits

- **The page trail is reported by the browser.** The banner's client component (`StaffViewPageTrail`) sends each path it shows to a server action. A staff member could stop it with dev tools. A server-side record in middleware would be harder to skip; it needs a Workers-compatible middleware and was left for later.
- **Live co-editing.** The book room (`workers/book-room`) checks the browser's own parent cookie, not the view cookie, so a view never joins a room as the viewed family. A staff member who is also signed in as a parent in the same browser reaches only their own family's rooms, as usual.
- **Analytics.** Product events from a view count as the viewed family's (first-party only, no child content). Leaving them out needs a flag on `recordProductEvent`.

## Where the code is

| Path | What |
|---|---|
| `packages/policy/src/actors.ts`, `src/can.ts` | `StaffViewMark`, `staffViewActions`, `isStaffView`, the `view_only` denial |
| `packages/policy/src/rules.ts` | `staffView.start` (staff only) |
| `packages/db/src/schema/staffView.ts`, migration `0032_add_staff_view.sql` | `staff_view_session`, `staff_view_page` |
| `packages/db/src/access/staffView.ts` | `findStaffViewTarget`, `startStaffView`, `resolveStaffView`, `endStaffView`, `recordStaffViewPage`, `sweepStaffViews` (internal, nightly) |
| `apps/web/lib/staffView/` | The cookie (`session.ts`, `currentStaffView`) and the server actions (`actions.ts`) |
| `apps/web/components/staffView/` | `StaffViewBanner`, `StaffViewPageTrail` |
| `apps/web/app/(admin)/admin/view-as/` | The lookup and start page |

## Open items

- **[ATTORNEY]** Staff seeing children's information through support viewing, without telling the parent. The direct notice and `/privacy` don't say yet that our staff may look at a family's data for support; decide whether they should, and whether the 1-year trail of family IDs after an account is deleted is acceptable.
- A server-side page trail (middleware), above.
- Narrower roles: any admin can start a view today. A support-only role needs a role field on `AdminActor` (see [staff-auth.md](staff-auth.md#open-items)).
