# The landing page and the parent-only waitlist (SS-45)

The public home page (`/`) is a marketing page for parents: "You're the authors and illustrators. We're the publisher." It is built from design B, "a real publisher for young authors" (SS-188; the boards are in the private "Landing page and waitlist – second draft" artifact linked from SS-189). At the bottom is the waitlist form, when it is open.

> **The waitlist is switched off in every environment (owner decision, SS-213).** `WAITLIST_OPEN` is `"false"` everywhere, so the landing page has no waitlist section, its "Get started" and "Sign in" links go to `/sign-in` (from there to `/sign-up`), and the join action refuses. The code, the table, the confirm and leave links already sent, the nightly deletion and the privacy notice's waitlist section all stay. See [Turning the form on](#turning-the-form-on) to bring it back.

**INTERIM, pending attorney review. [ATTORNEY]** All the copy on the page, in the emails and in the notice's waitlist section is a draft. Nothing here is legal advice. See [Open decisions](#open-decisions).

## What the waitlist collects

| Collected | Why |
|---|---|
| A grown-up's email address (lowercased) | To send the confirmation email and, once confirmed, news about our launch |
| The time they ticked "I'm 18 or older, and I'm a parent or legal guardian" | The adult attestation |
| The time they confirmed, hashes of the newest links, and a count of emails sent | Double opt-in and the resend limit |

Nothing else: no name, nothing about a child, no IP address, no user agent, no cookie. A test fails if `waitlist_entry` gains a column (`packages/db/test/schema.test.ts`), and the server action refuses a form with any other field.

## Double opt-in

1. The parent enters their address, ticks the adult box and passes Turnstile. The server checks all three (zod, then Cloudflare's `siteverify` for the hostname and the `waitlist` action) and stores the address as **unconfirmed**.
2. We email one link. It works **once, for 24 hours**. The address is on the list only after the link is opened (`/waitlist/confirm`).
3. Opening the link again changes nothing ("You're already on the waitlist"). An expired, replaced or made-up link confirms nothing and shows no address.

**The form never shows whether an address is already on the list.** A new address, an unconfirmed one, a confirmed one and one past its email limit all get the same "Check your email to confirm" card. What differs is the email: a new or unconfirmed address gets the confirmation link; a confirmed one gets a short "you're already on the list" note with a fresh link to leave.

| Limit | Value | Where |
|---|---|---|
| Confirmation link | 24 hours, single use; a newer email replaces the older link | `waitlistPeriods.confirmLinkHours` |
| Emails to one address | 3 in 24 hours, the first included; past that nothing is sent and nothing changes | `maxConfirmationEmails`, `confirmationEmailWindowHours` |
| New addresses, everyone together | 200 an hour; past that the form says to try again later, and it alerts | `maxNewAddressesPerHour` |

The periods are in `packages/policy/src/waitlist.ts`. There is no per-IP limit because we don't store IP addresses; Turnstile and the two limits above are the protection against the form being used to email strangers. A WAF rate-limiting rule on `/` POSTs is a sensible addition once the site has a real hostname.

## Leaving, retention and deletion

Indefinite retention is not allowed. The schedule is `waitlistRetentionSchedule` (`packages/policy/src/waitlist.ts`), shown on `/privacy#waitlist` and enforced by the nightly `waitlist` rule.

| When | What happens | Code |
|---|---|---|
| Never confirmed | Deleted 7 days after the address was (last) entered | `purgeWaitlist`, `waitlistRule` |
| Confirmed | Kept until the owner leaves, and **at most 24 months** after confirming (proposed, see open decisions) | `purgeWaitlist` |
| A confirmation link's 24 hours are up | Its hash is cleared from the row that night | `purgeWaitlist` |
| "Leave the waitlist" (the link in every waitlist email) | The page asks first, so a mail scanner that opens the link deletes nothing; the button deletes the row at once, confirmed or not | `/waitlist/leave`, `leaveWaitlistAction`, `leaveWaitlist` |
| Lost the email | Entering the address on the form again sends a fresh link to leave (only while the form is open) | `joinWaitlist` |
| The parent deletes their whole account (SS-165) | A waitlist entry with a parent's address goes in the same batch (not while the family is on legal hold: the deletion itself waits) | `waitlistDeletionStatement`, `accountDeletion.ts` |
| At the email provider | A waitlist address with no parent account is deleted from Plunk the night after each email (the existing `email-contacts` rule, SS-180); every waitlist email goes through `trackedSender` | `emailContacts.ts` |
| Backups | Roll off within 30 days, as for everything else ([backups.md](backups.md)) | |

So the page and the notice don't promise instant deletion everywhere: "we delete your address from the list straight away; copies in our backups are gone within 30 days".

Monitoring: the `waitlist` rule's counts go to `RETENTION_METRICS` like every retention rule, and it logs `retention.waitlist` (counts only). A failing rule fails the sweep, which retries and alerts ([retention.md](retention.md#monitoring)).

## Who can read the list

Nobody, through the app. `packages/db/src/access/waitlist/` exports no function that lists or exports addresses, no policy action reads the waitlist, and a test pins the exported names. Joining, confirming and leaving are done by a visitor with no account, so, like parent sign-up and staff enrollment, they are a session-less exception to "authorize first": what lets a caller touch a row is the secret from the email, compared in constant time with the stored SHA-256 hash, and it only ever reaches its own row. The nightly rule goes through `can()` (`retention.purgeWaitlist`, the retention job only) and returns counts.

Sending the launch email is not built. It needs its own ticket: an operator or job path that reads confirmed addresses (a new policy action), a leave link per email (today a row holds one leave-link hash, replaced by each newer email), and the legal review of what that email says.

## Tokens, logs and analytics

- A link's token is `<row id>.<32 random bytes>`. Only the SHA-256 of the secret is stored. The confirm and leave pages send no referrer and aren't indexed.
- Logs carry outcomes only (`waitlist.join`, `waitlist.confirm`, `waitlist.leave`), never an address or a token. The web Worker's invocation logs are off, so the link URLs aren't logged either.
- No product analytics event is recorded for the waitlist: product analytics (`recordProductEvent`) are tied to a family's `analytics` consent, and a visitor has no family. Instead, ID-free counts of landing page visits, new confirmation emails and confirmed sign-ups go to their own dataset, written on the server (SS-48, [observability.md](observability.md#landing-page-and-waitlist-counts-ss-48)): no address, ID, IP, user agent or cookie. No third-party analytics, pixels, fonts or embeds are on the page; the only other origin it loads is Turnstile.

## The page

- `apps/web/app/(marketing)/page.tsx`, `components/marketing/`. The grown-up skin plus the marketing tokens ([skins.md](skins.md#the-marketing-pages-ss-45)). The serif is Newsreader (SIL OFL 1.1), self-hosted from npm (`@fontsource-variable/newsreader`); its licence is `apps/web/public/licenses/newsreader-OFL.txt`.
- The sample books are synthetic: three SVG drawings made for the page (`apps/web/public/marketing/`), made-up titles, and "a young author" in place of a name. Never a real child's name, drawing or book.
- No prices (the pricing test is SS-46), no testimonials, statistics, awards, dates or countdowns, no pre-ticked box. "Storybook Studio" is a working name (SS-47).
- Turnstile: `/` is in `turnstilePaths`, so it gets the strict policy plus Turnstile's origin; every other marketing page stays strict ([network-audit.md](network-audit.md)).
- The safety lines **"We never show ads to you or your child"** and **"We don't sell your family's information"** are product commitments (owner decision, 2026-12-19), recorded in [product-plan.md](product-plan.md) §6.

## Turning the form on

The form is open only where **all** of these hold; anywhere else the landing page leaves it out and sends visitors to `/sign-in`, and the server action refuses (`openWaitlist`, `parseWaitlistConfig`):

| Setting | Where | Today |
|---|---|---|
| `WAITLIST_OPEN` = `"true"` | `vars` in `apps/web/wrangler.jsonc` | **`false` everywhere** (SS-213). In production it also needs the copy's legal review first |
| `APP_URL` (https outside local) | `vars` | Set for staging only |
| `TURNSTILE_SITE_KEY` and the `TURNSTILE_SECRET_KEY` secret | `vars` / `wrangler secret` | Staging has its widget; the widget's hostname list must include the site's hostname |
| An email sender: `PLUNK_SECRET_KEY` and `EMAIL_FROM` secrets | `wrangler secret`, [email.md](email.md#turning-email-on-owner) | **Not set anywhere**: no Plunk account exists yet |

When you turn it back on, also:

- Put the waitlist wording on `/privacy#waitlist` back in the present tense (it says the list is closed to new sign-ups), with the line about entering the address again to get a fresh leave link.
- Bring back the E2E test that fills in the form. `apps/web/e2e/waitlist.spec.ts` covers the closed page and the links already sent; the version before SS-213 in git history covers joining.

Locally the emails go to `apps/web/.dev-outbox/`. The jobs Worker needs nothing new: the `waitlist` rule uses the D1 binding it already has. Migration `0035_add_waitlist.sql` runs with the deploy.

## Open decisions

For the owner and the attorney. None blocks the code; all block opening the form in production.

1. **Legal review of all the safety copy** on the page, in particular the two lines that go beyond the earlier plan ("never show ads", "don't sell"), "not used to train AI", and "download or delete at any time". **[ATTORNEY]**
2. **The adult attestation wording** ("I'm 18 or older, and I'm a parent or legal guardian") and whether an attestation is enough to treat the list as adults-only. **[ATTORNEY]**
3. **Retention of confirmed addresses: 24 months** after confirming is a proposal (the same period as an inactive account); the plans give none. **[ATTORNEY]**
4. **Interim defaults** shown to the owner on 2026-12-19 and not changed: launch news only; 24-hour link; 7 days for unconfirmed addresses; deletion wording that follows the real schedule; the form never reveals who is on the list. Also interim, chosen here: 3 emails per address per 24 hours and 200 new addresses an hour.
5. **The waitlist section of the privacy notice** (`/privacy#waitlist`) is new wording. The direct notice and its version, which the consent flow uses, are unchanged. **[ATTORNEY]**
6. **Marketing email through Plunk.** The terms check in [email.md](email.md) covered account email to parents. The confirmation email is transactional; launch news is marketing email, which needs its own look (CAN-SPAM: a postal address and a working opt-out in every message) before anything is sent. **[ATTORNEY]**
7. **Brand name (SS-47)**, the footer's company name (left out until there is one) and the **print specs** on the page (from the product plan; confirm with the print vendor).
8. **Newsreader's licence**: SIL OFL 1.1, with the licence file shipped in `public/licenses/`. Confirm that is all the attribution wanted.
