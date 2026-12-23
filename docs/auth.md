# Parent sign-up and sign-in (SS-60)

Parents (account owners) sign up and sign in with email and password, or with Google where it is configured (SS-213, [below](#google-sign-in-ss-213)). It runs on **Better Auth on D1** (product plan §7), with **Turnstile** on sign-up and sign-in. Children never get an account here: they sign in by picture password or PIN under a parent's session in kid mode (SS-64, [child-profiles.md](child-profiles.md#signing-in-ss-64)). The next set-up step, the direct notice and verifiable parental consent, is in [consent.md](consent.md). Staff sign in separately, with their own accounts, cookie and secret: see [staff-auth.md](staff-auth.md) (SS-171).

## What happens

| Step | What the server does |
|---|---|
| Sign-up (`/sign-up`) | Checks the Turnstile token. Creates an empty family and the parent (name, email, password hash). Sends a verification email. Sets no session cookie. Asks nothing about a child. |
| Duplicate email | Answers exactly like a new sign-up, so nobody can test whether an email has an account. No second account is made. |
| Sign-in before verifying | Refused (403). A fresh verification link is sent. |
| Verification link | Works once, for 1 hour. Marks the email verified and signs the parent in. |
| Sign-in (`/sign-in`) | Checks the Turnstile token and the password, then sets the session cookie. |
| Every request | `currentParent()` (`apps/web/lib/auth.ts`) turns the session cookie into a policy actor. It returns null unless the session is valid **and** the email is verified. The family ID comes from the database, never from the request. |
| Parent area (`/family`, ...) | The `(parent)` layout sends anyone without a verified session to `/sign-in`. Pages still check the policy layer for every family resource. |

## Google sign-in (SS-213)

"Continue with Google" on `/sign-in` and `/sign-up`, for **parents only**. It is optional: it appears only where both Google secrets are set, and without them `/api/auth/sign-in/social` answers 404 and email sign-in works as before.

| Step | What happens |
|---|---|
| The button | Checks the Turnstile token on the server, then sends the browser to `accounts.google.com` as a full page load. No Google script, frame, font or image is on our pages, so the Content Security Policy is unchanged. Google always asks which account to use (`prompt: select_account`) |
| New parent | Creates the empty family and the parent (name, email) and goes to `/family`. Google must say the email is verified; if it doesn't, there is no session and we send our own verification link |
| Returning parent, no grown-up PIN yet | Signed in, on to the family |
| Returning parent with a grown-up PIN | **The session starts in kid mode**, on `/kids/grown-up`: the PIN opens the parent area |
| Email that already has a password account | Refused, with "Sign in with your password instead". Accounts are never linked by email |
| Cancelled or failed | Back to `/sign-in` with a plain message; Google's error code is never shown |

**Why a Google session starts in kid mode.** On a shared tablet the parent's Google account usually stays signed in. Without this, a child could sign out of kid mode and tap "Continue with Google" to be back as the parent, with no password. The row is written with the session itself (`databaseHooks.session.create.after` in `parentAuth.ts`), not by the page the parent lands on, so skipping that page doesn't skip the PIN.

**Why a Google parent also chooses a password.** Replacing a forgotten PIN and deleting the account both need the account password. A Google parent has none, so they choose one with their first PIN (`setGrownUpPin`, `needsPassword`). That is possible only while no PIN is set. Afterwards everything works as for any other parent, and they can sign in either way.

**What we keep.** Google's ID for the account (`auth_account.account_id`), the name and the email. Not the profile picture, the access, refresh or ID tokens, or the scopes: we never call Google again. Only the redirect flow is allowed, never an ID token posted by the browser. Nothing about a child is sent to Google; it does learn that the parent signed in here. The wording on `/privacy#google` is interim. **[ATTORNEY]**

**Turning it on (owner), per environment.** Use a separate Google OAuth client for each.

1. In Google Cloud (APIs & Services), set up the OAuth consent screen: external, scopes `openid`, `email` and `profile` only.
2. Create an OAuth client ID of type "Web application" with one authorized redirect URI: `<APP_URL>/api/auth/callback/google`. No JavaScript origins are needed.
3. From `apps/web`: `wrangler secret put GOOGLE_CLIENT_ID --env <env>` and `wrangler secret put GOOGLE_CLIENT_SECRET --env <env>`. With only one set, Google sign-in stays off and an error is logged.

It also needs everything email sign-in needs (see [Settings](#settings)): while `/api/auth/*` answers 503, so does this.

## Grown-up PIN (SS-65)

A separate 4-digit PIN for the **parent approval gate** (product plan §3.5, §7), so the account password never has to be typed on a shared tablet. Code: `packages/db/src/access/grownUpPin.ts`; screens: `/settings/grown-up-pin`, the reusable `GrownUpPinGate` (`apps/web/components/grownUp/`) and `/kids/grown-up`.

| What | How |
|---|---|
| Set-up | Step 2 of family set-up, before consent: `/family` asks for it until it is set. Parents who signed up before SS-65 see the same prompt, and every gated screen sends them to set one first |
| Setting or changing it | Needs the **account password** (checked by Better Auth's server-only `verifyPassword`), never the old PIN, so a forgotten PIN is always replaced this way. A parent who signed up with Google chooses that password with their first PIN (SS-213) |
| Rules | Exactly 4 digits; not one digit repeated or a run (1111, 1234, 9876); **different from every child PIN in the family**, and a new child PIN must differ from it. Adding a child needs the gate open, so that check can't be used to guess the grown-up PIN |
| Storage | PBKDF2-SHA256 hash in `parent_user.grown_up_pin_hash` (as child PINs). The PIN and password are never stored, returned or logged |
| The gate | A right PIN opens the gate on **this session only**, for 10 minutes (`grown_up_unlock`, `grownUpUnlockTtlMs`). While it is open, `getParentActor` sets `grownUpPinVerified`. It closes when it expires, on "Lock now", when kid mode starts, when the session ends, and on the parent's other sessions when the PIN is changed |
| What it gates | In the policy (`packages/policy`, `pin: true`): changing consent (giving or withdrawing VPC, any toggle on or off), adding a child and changing a child's AI level, approving print, sharing, publishing, inviting a co-author, ordering and deleting the family. Later tickets reuse `GrownUpPinGate` and the policy flag |
| Kid mode | "I'm a grown-up" asks for the PIN (`exitKidMode`), ends kid mode and opens the gate. Signing out still works and needs the password to come back, or Google and then the PIN (SS-213) |
| Rate limit and lockout | At most **5 wrong PINs per parent in 15 minutes** (across devices), and separately 5 wrong passwords when setting it. Each attempt is recorded before it is checked. Over the limit nothing is checked and the parent is locked out until the window passes; one `grown_up_pin.locked_out` audit row is written. Setting a new PIN with the password ends a PIN lockout |
| Audit | `grown_up_pin.set`, `grown_up_pin.changed`, `grown_up_gate.unlocked`, `kid_mode.ended`, `grown_up_pin.locked_out`, `child_profile.ai_level_changed`: IDs only |

Why withdrawal also needs the PIN: COPPA lets a parent withdraw consent at any time, and §312.6(a) asks the operator to make sure the person asking is the parent. The PIN is that check on a shared device, and it never blocks the parent, because the account password replaces a forgotten PIN at any time. Interim, pending attorney review (see the PR for SS-65).

## Sessions and cookies

- The session cookie is **HTTP-only**, **SameSite=Lax**, host-only (no `Domain`) and, outside local development, **Secure** with the `__Secure-` prefix.
- **Scoped per environment:** the cookie is named `storybook-<env>.session_token`, and each environment has its own `BETTER_AUTH_SECRET` and its own D1. A cookie from one environment is never read by another.
- Sessions last 7 days. While a parent uses the parent area, `SessionKeepAlive` calls `GET /api/auth/get-session` on load and every 6 hours; once a session is more than a day old, that call extends it and sends the refreshed cookie. `currentParent()` never extends a session, because Server Components can't set cookies. Sign-out deletes the session row.
- The origin check and CSRF check are on everywhere; only `APP_URL` is a trusted origin.
- No IP address or user agent is stored with a session (data minimization).
- Rate limits per client: sign-up 5 a minute, sign-in 10 a minute, starting a Google sign-in 10 a minute, resending verification 3 a minute. The limiter keeps counts in each Worker instance's memory, so it is a first line only; Turnstile is the main bot protection.

## Data and retention

| Table | Holds | Deleted |
|---|---|---|
| `parent_user` | Name, email, verified flag, role. `image` is always empty | With the family |
| `auth_account` | The password hash (Better Auth's scrypt). For Google (SS-213), Google's ID for the account; its token and scope columns stay empty | With the parent |
| `auth_session` | Session token and expiry | On sign-out, and with the parent |
| `auth_verification` | One-time verification tokens | When used, and with the parent |
| `child_session` | Kid mode on one session: which child is signed in (IDs and times only, SS-64) | With the session (sign-out, or leaving kid mode with the grown-up PIN), the family; a deleted child sets it back to the picker |
| `parent_user.grown_up_pin_hash` | The grown-up PIN's hash (SS-65) | Replaced when the PIN changes; with the parent |
| `grown_up_unlock` | The approval gate open on one session: IDs and an expiry (SS-65) | On lock, kid mode, a PIN change, with the session and the parent |
| `grown_up_attempt` | Parent ID, kind (`pin` or `password`) and time of each attempt. No PIN, password, IP or device data | On a right answer, once older than 15 minutes (pruned on every attempt), and with the parent |

Open: a retention job to delete expired sessions, expired verification rows and accounts never verified (see the PR for SS-60).

## Settings

| Name | Kind | Where |
|---|---|---|
| `APP_ENV` | var | `wrangler.jsonc`, per environment |
| `APP_URL` | var | The app's origin; links in email point here. Must be `https` outside local. Locally in `.dev.vars` |
| `TURNSTILE_SITE_KEY` | var (public) | `wrangler.jsonc`. Locally, Cloudflare's published test key, which always passes |
| `BETTER_AUTH_SECRET` | secret | `wrangler secret put BETTER_AUTH_SECRET --env <env>`; at least 32 characters, different per environment |
| `TURNSTILE_SECRET_KEY` | secret | `wrangler secret put TURNSTILE_SECRET_KEY --env <env>`. Locally, Cloudflare's published test secret |
| `PLUNK_SECRET_KEY`, `EMAIL_FROM` | secrets | `wrangler secret put <NAME> --env <env>`. The email sender (Plunk, SS-170, `apps/web/lib/email.ts`). Not used locally: local email goes to `.dev-outbox/`. See [email.md](email.md) |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | secrets, optional | `wrangler secret put <NAME> --env <env>`. Google sign-in (SS-213). **Not set anywhere yet**. Locally in `.dev.vars` |

If any of these except the Google pair is missing, `/api/auth/*` answers **503** and the sign-up and sign-in pages say sign-in isn't available. Nothing runs half-configured.

## Local development

1. `cp apps/web/.dev.vars.example apps/web/.dev.vars` and set `BETTER_AUTH_SECRET` (`openssl rand -base64 32`).
2. `npm run db:migrate:local`, then `npm run dev`.
3. Sign up at http://localhost:3000/sign-up. The Turnstile test keys always pass.
4. The verification email is written to `apps/web/.dev-outbox/` (gitignored) instead of being sent. Open the newest file and follow the link.

## Deployed environments

### Staging (SS-162)

Staging runs on `https://staging.storybookstudio.digital` (SS-195), behind Cloudflare Access: only members of the Storybook Studio team Access group, managed in the Zero Trust dashboard, can reach it. Sign-in steps and the rules for test data are in [environments.md](environments.md#staging-access). **Synthetic data only.**

| Setting | Staging |
|---|---|
| `APP_URL` | The staging URL above (`wrangler.jsonc`) |
| `TURNSTILE_SITE_KEY` | The staging widget's site key (`wrangler.jsonc`). The widget allows the staging hostnames only, Managed mode |
| `TURNSTILE_SECRET_KEY` | Set as a Worker secret on `storybook-studio-web-staging` |
| `BETTER_AUTH_SECRET` | Set as a Worker secret |
| Email sender | **Not configured** (`PLUNK_SECRET_KEY` and `EMAIL_FROM` unset). See below |

So `/api/auth/*` on staging still answers **503** until the Plunk secrets are set, and the sign-up and sign-in pages say sign-in isn't available. That is the intended fail-closed state, not a bug.

**Why there is no email sender yet.** The provider is Plunk (owner decision, SS-170, 2026-12-15; it replaced the earlier Cloudflare Email Sending option, which needed a Cloudflare-DNS domain and the Workers Paid plan). The adapter is in the code; what's missing is a Plunk project with a verified sending domain, which waits on a domain (the brand domain is SS-47). To finish it, the owner follows [email.md](email.md#turning-email-on-owner): a Plunk project per environment with tracking off, the sending domain verified, a secret key with `emails: write` and `contacts: write` only (SS-180), then `wrangler secret put PLUNK_SECRET_KEY --env staging` and `wrangler secret put EMAIL_FROM --env staging` from `apps/web` (and from `workers/jobs`, for the retention emails). No code change is needed.

### Dev and production

Both are closed (no `workers.dev`, routes or custom domains). The production domain is SS-47. For each, once it has a hostname:

1. **Hostname.** Set `APP_URL`.
2. **Turnstile widget.** In the Cloudflare dashboard (Turnstile → Add widget), one widget for that hostname, Managed mode. Its site key goes in `TURNSTILE_SITE_KEY` for that environment in `apps/web/wrangler.jsonc`, its secret with `wrangler secret put TURNSTILE_SECRET_KEY --env <env>`.
3. **`BETTER_AUTH_SECRET`** with `wrangler secret put`.
4. **Email sender**: the Plunk secrets, as for staging above (production only after the attorney's review of the terms, [email.md](email.md)).

## Where the code is

| Path | What |
|---|---|
| `packages/db/src/access/auth/` | Better Auth configuration, Turnstile, email verification, `getParentActor` |
| `packages/db/src/schema/auth.ts` | `auth_session`, `auth_account`, `auth_verification` |
| `packages/db/test/access/auth.authz.test.ts` | End-to-end tests on a local D1: verification, Turnstile, cookies, cross-family isolation |
| `packages/db/test/access/googleSignIn.authz.test.ts` | Google sign-in on a local D1, with a stand-in for Google's token endpoint |
| `apps/web/app/api/auth/[...all]/route.ts` | The auth endpoints |
| `apps/web/app/(account)/` | Sign-up and sign-in pages |
| `apps/web/lib/auth.ts`, `apps/web/lib/email.ts` | `currentParent()`, `getParentAuth()`, the email transport |

Better Auth runs before there is an actor, so it is the one place that writes to D1 without `can()`. It is limited to `parent_user`, the `auth_*` tables, the new family row and, for a Google sign-in, the `child_session` row that starts it in kid mode.
