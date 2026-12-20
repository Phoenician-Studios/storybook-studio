# Staff sign-in (SS-171)

Staff (our own team: safety review, support, print QA) sign in to the admin surface under `/admin` with a staff account: email, password, Turnstile, then a code from an authenticator app (TOTP). Staff accounts have nothing to do with parent accounts ([auth.md](auth.md)): separate tables, cookie, secret and Better Auth instance. `currentStaff()` (`apps/web/lib/staff/session.ts`) turns a verified staff session into the policy layer's `AdminActor`, which the admin review queue (SS-110) and staff tools use.

## What happens

| Step | What the server does |
|---|---|
| Account created | Only by an operator with the CLI (`npm run staff-account`, below). There is **no staff sign-up**: no page, no endpoint (`/sign-up/email` is disabled and not forwarded) |
| Enrollment (`/admin/enroll#<token>`) | The one-time link (24 hours) shows a new TOTP secret for an authenticator app. The staff member sets a password (15–128 characters: [NIST SP 800-63B-4](https://pages.nist.gov/800-63-4/sp800-63b/passwords) asks 15 for a password used alone; we ask it even with TOTP) and enters a code from the app. Only then, in one batch, does the account get its password hash, its second factor and `two_factor_enabled`; every write in that batch is conditional on the same link still being valid, so a link reset or disabled while it was being completed installs nothing. The 10 recovery codes are shown once |
| Sign-in step 1 (`/admin/sign-in`) | Turnstile and the password. A right password never gives a session: Better Auth's two-factor plugin answers with a 10-minute second-factor challenge (a signed cookie) |
| Sign-in step 2 | A TOTP code, or one recovery code (each works once). "Trust this device" is forced off: every sign-in asks for the second factor |
| Every request | `currentStaff()` returns an `AdminActor` only for a live session in `staff_auth_session` of an account that has the `admin` role, is enrolled (password, TOTP and `two_factor_enabled`) and isn't disabled. Its `staffId` is the staff **handle** (the pseudonymous ID staff tools record, for example `legal_hold.set_by`) |
| `/admin/account` | Who you are signed in as, when the session ends, and sign-out. Checks `staffArea.enter` (staff only) |
| Sign-out | Deletes the session row and the cookie |

A parent session never becomes a staff actor, and a staff session never becomes a parent actor: the cookies have different names and paths, are signed with different secrets (the config refuses a `STAFF_AUTH_SECRET` equal to `BETTER_AUTH_SECRET`), and each instance reads only its own session table. The same email can be a parent and a staff member; the accounts don't link. Tests: `packages/db/test/access/staffAuth.authz.test.ts`, "staff and parent sessions never cross". The staff view (SS-190, [staff-view.md](staff-view.md)) keeps this: it shows the app as a parent or child through a third, view-only cookie and never makes a parent session.

## Sessions and cookies

- **12 hours, never extended** (`staffAuthPeriods.sessionHours`, `disableSessionRefresh`). Then a new sign-in, with the second factor.
- The cookie is `storybook-<env>-staff.session_token` (parent: `storybook-<env>.session_token`), HTTP-only, **SameSite=Strict**, host-only, **`Path=/admin`** (never sent to parent or kid pages), and outside local development `Secure` with the `__Secure-` prefix.
- Origin and CSRF checks on; only `APP_URL` is a trusted origin. The enrollment endpoint checks the `Origin` header itself.
- No IP address or user agent is stored with a session.
- `/admin/api/auth/*` forwards only `sign-in/email`, `two-factor/verify-totp`, `two-factor/verify-backup-code` and `sign-out`, by POST. Everything else is 404, and the rest of Better Auth's endpoints (sign-up, password change, session lists, two-factor enable/disable, viewing or regenerating recovery codes) are also disabled inside.

## Attempts and lockout

| Limit | How |
|---|---|
| Per account | **5 failed attempts** (wrong password or wrong code) **in 15 minutes** lock sign-in for that account until the window passes, even with the right password. Counted from the audit trail, across all Worker instances. One `locked_out` event per window. The two-factor plugin also locks after 5 failed codes for 15 minutes, and a single challenge allows 5 tries |
| Per client | Better Auth's in-memory limiter: 5 a minute on each sign-in step, keyed by `cf-connecting-ip`. Per Worker instance only, a first line |
| Bots | Turnstile on the password step, the same widget and keys as parent sign-in (same hostname) |

An email with no account, a disabled account and an unenrolled account all answer like a wrong password, so the form can't be used to find staff emails. On staging and production the whole surface is also behind Cloudflare Access (below), so only team members can reach the form at all; that is also why a per-account lockout is acceptable (someone outside the team can't lock a staff member out).

## Audit trail and what it doesn't keep

`staff_auth_event`, one row per sign-in, sign-out, failed password, failed second factor, lockout, and every account change (created, enrollment reissued, enrolled, disabled, removed, removed by the retention job). Each row: the staff user ID and handle, the kind, the method (`totp` or `recovery_code`) for second-factor rows, the operator's handle for account changes, and the time.

**Not kept, on purpose:** IP addresses, user agents, the email typed into the form, passwords, codes, tokens, secrets. Decision and why:

- **No IP address.** The trail answers "which staff account signed in, when, with which factor, and what failed". Who reached the host is already in Cloudflare Access's own audit logs (staging, and production once its Access application exists), tied to the person's Access identity, so a second copy of IPs in D1 would add personal data without adding an answer. The rate limiter needs the client IP only in memory, for a minute.
- **No typed email for an unknown account.** People sometimes type a password into the email box; storing that would put a secret in the log. A failed attempt for an unknown email leaves no row at all (the in-memory rate limiter and Turnstile cover it).
- **Handles, not names or emails.** Handles are pseudonymous and are what the legal-hold trail records too.
- Server logs (`serverLog`) get only error class names and setting names.

## Retention and deletion

Staff data is employee data, not children's information, so its schedule is internal: `staffRetentionSchedule` in [packages/policy/src/staffRetention.ts](../packages/policy/src/staffRetention.ts), not the direct notice or `/privacy`. The nightly retention sweep enforces every row (rule `staff-auth-records`, `purgeStaffAuthRecords`, action `retention.purgeStaffAuth`, retention job only), and the sweep's coverage test includes these rows.

| Row | Data | Kept | Deleted |
|---|---|---|---|
| `staff_accounts` | `staff_user`, `staff_auth_account` (password hash), `staff_two_factor` (TOTP secret encrypted, recovery codes hashed) | While the person is on staff | `remove` with the CLI when someone leaves (cascades); automatically **30 days** after `disable`, or 30 days after an enrollment link ran out unused |
| `staff_sessions` | `staff_auth_session`, `staff_auth_verification` (second-factor challenges), `staff_enrollment` (links) | 12 hours, 10 minutes, 24 hours | Sign-out; `disable`, `reset-enrollment` and `remove`; every expired one nightly |
| `staff_sign_in_audit` | `staff_auth_event` | **1 year** | Nightly once older than a year, also after the account is removed |
| `staff_view_trail` | `staff_view_session`, `staff_view_page` (SS-190, [staff-view.md](staff-view.md)) | **1 year** after the view ended | Nightly once a year past its end; open views whose staff session has gone are closed first |

**Interim, pending attorney review.** The 30-day grace after disabling lets a mistaken disable be undone without keeping a leaver's credentials around. The 1-year audit period follows the common floor for security audit trails (PCI DSS v4.0 requirement 10.5.1: "retain audit log history for at least 12 months", [summary](https://learn.microsoft.com/en-ca/entra/standards/pci-requirement-10)), long enough to look into misuse of the staff tools found months later. Staff data falls outside COPPA's retention rule (§312.10 is about children's information), but the staff tools reach children's data, so strong staff authentication is part of the written security program COPPA §312.8 now requires (amended 2025, compliance from 2026-04-22; [16 CFR 312.8](https://www.law.cornell.edu/cfr/text/16/312.8), [DLA Piper](https://www.dlapiper.com/en-ie/insights/publications/2025/01/ftc-finalizes-changes-to-coppa)). If California's CCPA ever applies to us, staff are "consumers" too and need a notice at collection with these periods; we are well under its thresholds today.

## Operator CLI: `npm run staff-account`

Run by a person from a checkout of this repo, with Cloudflare credentials that have D1 access to the environment (`wrangler login`, or a `CLOUDFLARE_API_TOKEN` with Account → D1 → Edit), like the legal-hold CLI. Those credentials are the real gate. `--operator` is your own handle and must be an active staff account in that environment, except to create the environment's first account.

```sh
npm ci
npm run staff-account -- list --env staging --operator <your-handle>
# Dry run first: prints what it would do
npm run staff-account -- create --env staging --operator <your-handle> --handle <new-handle> --email <work-email>
npm run staff-account -- create --env staging --operator <your-handle> --handle <new-handle> --email <work-email> --apply
# Lost phone, or a link that ran out: ends the old password, TOTP and sessions now, prints a new link
npm run staff-account -- reset-enrollment --env staging --operator <your-handle> --handle <handle> --apply
# Someone leaves, or a device is stolen: sign-in stops and every session ends now
npm run staff-account -- disable --env staging --operator <your-handle> --handle <handle> --apply
npm run staff-account -- remove  --env staging --operator <your-handle> --handle <handle> --apply
# Production changes also need --confirm-env production
```

- `--env` is `local`, `dev`, `staging` or `production`; the database comes from `apps/web/wrangler.jsonc`, never a typed ID. `local` is the D1 that `npm run dev` serves (`apps/web/.wrangler`).
- Changes only print unless `--apply` is given; on production they also need `--confirm-env production`.
- `create` and `reset-enrollment` print the enrollment link (`<APP_URL>/admin/enroll#<token>`). The token is in the fragment, so browsers don't send it to the server or keep it in logs; only its SHA-256 is stored. **Give the link only to that person**, in person or a direct message, never a shared channel, ticket or email thread. The operator never sees the new password, the TOTP secret or the recovery codes.
- Handles are 3–32 lowercase letters, digits and dashes, never a name or email. A handle isn't reused while any record still names it (an account, the staff audit trail, a legal hold or its events), so a new person never inherits a former member's history. A future table that records staff handles must be added to that check (`handleTaken` in `accounts.ts`).
- Output: handles, statuses, dates and the link. No emails, secrets or codes.

**First account in an environment:** `create` with your own handle as `--operator` and `--handle`, then open the link on that environment.

## Cloudflare Access

**Staging:** no change needed. The staging Access application covers the whole staging host (`staging.storybookstudio.digital`, SS-195), `/admin` included, so a person needs a team Access login before the staff sign-in page even loads, and then the staff password and TOTP. The smoke check should also try `/admin/sign-in`; see open items.

**Production (and dev), once they have a hostname (SS-47).** Cloudflare Access is on the Zero Trust free plan (up to 50 users), no paid product. A person with Zero Trust access:

1. Zero Trust → Access → Applications → Add an application → **Self-hosted**.
2. Name it, for example "Storybook Studio admin (production)". Session duration 12 hours (matches the staff session).
3. Destination: the production hostname with path **`admin`** (it covers `/admin` and everything under it: the pages and `/admin/api/*`). Add a second destination for the same path on any other hostname the Worker answers on.
4. Identity providers: One-time PIN (and Cloudflare, if wanted), as on staging.
5. One policy: **Allow**, include the staff Access group (by reference, as on staging; a staff-only group if the team group is wider than staff). Don't list emails in the application.
6. Check from a private window: `/admin/sign-in` redirects to the Access login; `/` and `/sign-in` don't.

Parent pages stay public; only `/admin` is behind Access. Defence in depth for later: have the Worker also verify Access's `Cf-Access-Jwt-Assertion` on `/admin` (open item).

## Settings and secrets

| Name | Kind | Where |
|---|---|---|
| `APP_ENV`, `APP_URL` | var | As for parent auth (`wrangler.jsonc`) |
| `TURNSTILE_SITE_KEY` | var (public) | As for parent auth: the same widget |
| `TURNSTILE_SECRET_KEY` | secret | As for parent auth: the same secret |
| **`STAFF_AUTH_SECRET`** | secret | `wrangler secret put STAFF_AUTH_SECRET --env <env>` from `apps/web`. At least 32 characters (`openssl rand -base64 32`), different per environment and **different from `BETTER_AUTH_SECRET`**. Locally in `apps/web/.dev.vars` |

If any is missing (or `STAFF_AUTH_SECRET` equals `BETTER_AUTH_SECRET`), `/admin/api/auth/*` and `/admin/api/enroll` answer **503**, `currentStaff()` is null, and the sign-in page says staff sign-in isn't available. No email sender is needed: nothing is emailed.

`STAFF_AUTH_SECRET` signs staff cookies, encrypts the TOTP secrets and keys the recovery-code hashes. **Rotating it signs everyone out and invalidates every enrollment:** after a rotation, run `reset-enrollment` for each staff account.

## Recovery codes

Ten codes of 16 characters (Crockford Base32, 80 bits each), shown once at enrollment. Stored as `h1:` + HMAC-SHA-256 with a key derived from `STAFF_AUTH_SECRET`, so a copy of the database alone can't be used or brute-forced. The sign-in hook hashes the typed code before the two-factor plugin compares it; the plugin stores and compares hashes only. A used code is removed. Out of codes, or lost the phone: an operator runs `reset-enrollment`.

## Legal-hold CLI and `--staff`

Since SS-171 the legal-hold CLI checks `--staff` against the environment's staff accounts: it must be an active (enrolled, not disabled) handle. While an environment has no staff accounts at all, it runs with a printed warning, so a hold can still be set there. This catches a mistyped or made-up handle; it doesn't prove who is typing, because anyone with the D1 credentials could also write to the staff tables. A signed staff token wouldn't change that: the CLI can't read the Worker's `STAFF_AUTH_SECRET` to check one, and anyone who holds the secret could mint one. So the recommendation stands: **SS-110's admin UI should replace the CLI for `set` and `clear`** (verified staff session, `legalHold.set` / `legalHold.clear` in the policy), keeping the CLI for break-glass use. See [legal-hold.md](legal-hold.md).

## Local development

1. In `apps/web/.dev.vars`, set `STAFF_AUTH_SECRET` (different from `BETTER_AUTH_SECRET`).
2. Apply the migrations to the D1 that `next dev` serves: `cd apps/web && npx wrangler d1 migrations apply DB --local` (the E2E set-up does the same). Then `npm run dev`.
3. `npm run staff-account -- create --env local --operator <handle> --handle <handle> --email <you>@example.test --apply` and open the printed `http://localhost:3000/admin/enroll#…` link. Any TOTP app works; the Turnstile test keys always pass.

## Where the code is

| Path | What |
|---|---|
| `packages/db/src/schema/staff.ts`, migration `0015_add_staff_auth.sql` | `staff_user`, `staff_auth_session`, `staff_auth_account`, `staff_auth_verification`, `staff_two_factor`, `staff_enrollment`, `staff_auth_event` |
| `packages/db/src/access/staffAuth/` | `staffAuth.ts` (the Better Auth instance and its hooks), `session.ts` (`getStaffActor`, `getStaffSession`), `enrollment.ts`, `accounts.ts` (operator functions), `recoveryCodes.ts`, `events.ts`, `config.ts` |
| `packages/db/src/access/retention/staffAuth.ts` | `purgeStaffAuthRecords` |
| `packages/db/scripts/staff-account/` | The operator CLI; `scripts/shared/d1.ts` is the connection both CLIs use |
| `packages/policy/src/staffRetention.ts` | `staffAuthPeriods`, `staffRetentionSchedule` |
| `packages/policy/src/rules.ts` | `staffArea.enter` (staff only), `retention.purgeStaffAuth` (retention job only) |
| `apps/web/lib/staff/session.ts` | `currentStaff()`, `currentStaffSession()`, `getStaffAuth()` |
| `apps/web/app/admin/api/auth/[...all]/route.ts`, `apps/web/app/admin/api/enroll/route.ts` | The staff endpoints |
| `apps/web/app/(staff)/admin/` | `sign-in`, `enroll`, `account` |
| `workers/jobs/src/handlers/retention.ts` | `staffAuthRecordsRule` (`staff-auth-records`) |

Like parent sign-in, staff sign-in, enrollment and the operator functions run before any staff actor exists, so they don't go through `can()`; they are confined to `packages/db/src/access/staffAuth/` and the staff tables. The nightly purge and the admin pages do go through the policy layer.

## Open items

- **Production and dev Access applications** on `/admin` (steps above), when those Workers get a hostname (SS-47). Until then they have no public route at all.
- **Verify the Access JWT in the Worker** on `/admin` (team domain and application AUD as vars), so a misconfigured Access application fails closed in the app too.
- **Smoke check:** add `/admin/sign-in` and `/admin/api/auth/sign-in/email` to `npm run smoke:staging`'s list of paths that must redirect to the Access login.
- **SS-110:** send staff to `/admin/review` after sign-in (done in SS-110). Still open: replace the legal-hold CLI's `set` and `clear` with the admin UI.
- **Roles:** only `admin` today. A narrower role (for example print QA only) needs a policy change: `AdminActor` has no role field yet.
- **QR code** on the enrollment page: today it shows an `otpauth://` link and the setup key; a self-hosted QR renderer would help desktop enrollment.
- **[ATTORNEY]** The staff retention periods and the decision to keep no IP addresses (above).
