# Email to parents (SS-170)

All email goes to the **parent's own address**. Children have no email address and receive nothing. Two senders use one adapter:

| Sender | Emails | Code |
|---|---|---|
| Web app (parent auth, SS-60) | Email verification | `apps/web/lib/email.ts` |
| Web app (turns, SS-89) | "It’s your turn on a book" to the next grown-up, or "A child in your family has a turn" to the family's parents; never to the person passing it | `passTurn` in packages/db `turns.ts`, through `apps/web/lib/email.ts` |
| Web app (the waitlist, SS-45) | The double opt-in confirmation ("Confirm your email for the Storybook Studio waitlist") and, when a confirmed address is entered again, "You’re already on the Storybook Studio waitlist". To the grown-up who entered the address; fixed copy, links only, each with the link to leave. Launch news is not sent yet and needs its own review ([waitlist.md](waitlist.md)) | `joinWaitlist` in packages/db `waitlist/`, through `apps/web/lib/email.ts` |
| Jobs Worker (retention, SS-66, SS-115) | Withdrawal reminders (day 1, day 23, "deleted"), warnings before an untouched-draft or inactive-account deletion (the `retention_warning` outbox) | `workers/jobs/src/email.ts` |

Both build a transport from `packages/email` (`emailTransportFor`), which implements the `EmailSender` interface of `@storybook-studio/db/access`.

## Provider: Plunk

**Owner decision, 2026-12-15:** the provider is [Plunk](https://www.useplunk.com) (hosted, `next-api.useplunk.com`). It replaces the earlier options in the product plan (Cloudflare Email Service or Postmark).

- One call per email: `POST /v1/send` with `Authorization: Bearer <secret key>` ([API reference](https://docs.useplunk.com/api-reference/public-api/sendEmail)). Plunk sends our HTML and derives the plain-text part itself.
- What we send: the parent's address, the sender (`Storybook Studio <EMAIL_FROM>`), the subject and the HTML body, with `subscribed: false`. Nothing else: no `data` fields (Plunk would store them on the contact), no headers, no attachments. `packages/email/test/plunk.test.ts` fails if the request grows.
- **No child content in any email.** The copy is fixed (packages/db `retention/warnings.ts`, `auth/email.ts`, `turns.ts`): no nicknames, book titles, drawings or story text. The parent signs in to see which draft. `workers/jobs/src/handlers/retention.authz.test.ts` checks the request bodies.
- One attempt per send, 10-second timeout. A failure throws `EmailSendError` (status and code only, never an address). The retention rules then fail, so the sweep retries and alerts; an unsent warning stays in the outbox and goes the next night. No `Idempotency-Key`: Plunk's docs don't say whether a failed request claims the key, so a retry could be refused and the warning silently lost. The cost is a possible duplicate email after an ambiguous failure.
- No real Plunk call in tests or CI: every test injects a fake `fetch`.

## Settings

Two Worker secrets per environment, on **both** Workers. Never commit a value, and never paste one in chat, Jira or a PR.

| Name | What | Set with |
|---|---|---|
| `PLUNK_SECRET_KEY` | A **secret** key (`sk_…`) from that environment's Plunk project. Not a public key (`pk_…`). A different project and key per environment | `wrangler secret put PLUNK_SECRET_KEY --env <dev\|staging\|production>`, from `apps/web` and again from `workers/jobs` |
| `EMAIL_FROM` | The sender address, on a domain verified in that Plunk project, for example `hello@mail.<domain>`. Not secret; kept as a secret so turning email on needs no code change | `wrangler secret put EMAIL_FROM --env <env>`, from `apps/web` and from `workers/jobs` |

| State | Web app | Jobs Worker |
|---|---|---|
| Both unset (today, everywhere) | Local: the `.dev-outbox/` files. Deployed: no sender, so sign-up fails closed (503) | No mailer: the rules skip and log `retention.reminder.skipped` / `retention.warning_email.skipped` (`reason: "email_not_configured"`); warnings wait in the outbox and on the dashboard; deletions still run on time |
| Both set and valid | Plunk (local keeps the outbox) | Plunk: the outbox drains on the next sweep |
| One set, or a malformed value | No sender, and `email.not_configured` (error, alert) | `EmailConfigError` fails the rule: the sweep retries and alerts |

## Vendor terms check (interim, pending attorney review) **[ATTORNEY]**

CLAUDE.md asks for a terms check before a new vendor (Legal Workplan §2.4/§2.8). This is an AI-researched check, **not legal advice**, of the pages below, read 2026-12-15, all "Last updated November 26, 2026". A licensed attorney must review it before real families use the service.

Sources: [Terms of Service](https://www.useplunk.com/terms), [Privacy Policy](https://www.useplunk.com/privacy), [Data Processing Agreement](https://www.useplunk.com/dpa), [Data retention](https://docs.useplunk.com/data-retention), [Open and click tracking](https://docs.useplunk.com/tracking).

| Question | What the terms say | Assessment |
|---|---|---|
| Who is the vendor | A sole trader registered in Belgium, trading as Plunk (the legal pages name the operator). Belgian law, courts of Antwerp. The source code is public (AGPL v3) | Small vendor: continuity risk. The AGPL code is a fallback (self-hosting), not a plan |
| Use of our data | Customer Data is processed "only as needed to provide and secure the Service and to comply with the law" (Terms §8.1). Plunk is our processor under the DPA and acts on documented instructions only (DPA §2.1–2.2) | OK |
| Sale, advertising, training | "We do not sell personal data and we do not share it for advertising" (Privacy §4). No clause permits training on Customer Data, and none expressly forbids it | OK for parent email; ask for an express no-training clause **[ATTORNEY]** |
| AI screening of outgoing email | For a **sample** of outgoing emails, Plunk sends the content through OpenRouter, Inc. (US) to an AI model provider (currently Google) to detect phishing and abuse, **as an independent controller**, not as our processor (DPA §2.3; Privacy §4, §7). "Content sent for screening is not kept by OpenRouter or the model provider after the check." A high-confidence flag can pause the project automatically | Acceptable only because our emails carry no child information. Mention it in our privacy notice (DPA §2.3 asks us to). Never add child content to an email **[ATTORNEY]** |
| Where data is stored | EEA: Hetzner (Germany) for the app, database and files; AWS EMEA SARL (Sweden) for sending, delivery notices and backups (DPA §8, Annex III). Transfers outside the EEA rely on adequacy (incl. the EU-US DPF) or SCCs | OK. Data leaves the US for the EU; note it in the privacy notice |
| Subprocessors | Hetzner, AWS (EU), Shipmail (support mail, Germany). 30 days' email notice before a change, with a right to object and end the contract (DPA §5). Plunk's own controller recipients also include Cloudflare (bot protection), Stripe and OpenRouter | OK |
| DPA | Yes: it forms part of the Terms and is accepted with them. Countersigned copy on request (DPA §1). GDPR Art. 28 terms, SCC Module 4 for non-EEA customers, UK and Swiss addenda | Request the countersigned copy. It is a GDPR DPA: no CCPA/CPRA "service provider" or COPPA §312.8 language, so the attorney should check whether a US addendum is needed **[ATTORNEY]** |
| Retention | Rendered email bodies cleared 90 days after sending; API logs 30 days; backups every 3 hours, the last five kept (gone within a day). **Email metadata (recipient, subject, sender, time, delivery events) kept indefinitely**, and contacts kept until we delete them. At the end of the contract, deletion within 30 days after any export period (DPA §10, data-retention docs) | Closed by SS-180: we delete each parent's contact, which deletes its email and event records too ([Retention at Plunk](#retention-at-plunk-ss-180)) |
| Security | TLS in transit, hashed passwords, per-project API keys with permissions and allowed sending domains, logical separation by project, ISO 27001 data centres, 30-day security logs (DPA Annex II). Breach notice within 48 hours (DPA §7). Audit once a year on 30 days' notice (DPA §9) | OK for parent email |
| Children | Plunk's own accounts are 18+ (Terms §2; Privacy §11). The acceptable-use rules forbid sexual content involving minors. Nothing about recipients' age | No conflict: we send only to parents, and no child data |
| Tracking | Open and click tracking is a project setting: Enabled, Disabled or Marketing only (tracking docs) | **Set it to Disabled** in every project. No pixels in our emails |
| Liability | Business customers: capped at the greater of 12 months' fees or EUR 100 (Terms §11.3); we indemnify Plunk for our content and contact lists (§11.6) | Low cap **[ATTORNEY]** |

**Conclusion (interim):** nothing rules Plunk out. It doesn't sell, advertise with or (under its terms) train on our data, and it hosts in the EU under a DPA that comes with the Terms. Conditions: no child content in any email (already true and tested), tracking Disabled, contact deletion (SS-180, done), and the attorney's review of the DPA (US coverage, an express no-training clause) and of the sampled AI screening.

The disclosures table lists Plunk as an integral service provider (`parent_email`, `packages/policy/src/disclosures.ts`) because it receives parents' addresses, though no child information. That row changed the direct notice to `direct-notice-2026-12-interim-11`.

## Retention at Plunk (SS-180)

**What Plunk keeps.** Every `POST /v1/send` creates or updates a **contact** for the recipient. Plunk keeps the contact until we delete it, and the **email records** on it (recipient, subject, sender, send time, status, delivery and open events) indefinitely; only the rendered body is cleared after 90 days ([data retention](https://docs.useplunk.com/data-retention)).

**What deleting a contact removes (checked 2026-12-15 in Plunk's AGPL source, branch `next`).** `DELETE /contacts/:id` (`apps/api/src/controllers/Contacts.ts`, needs `contacts: write`) calls `ContactService.delete`, which deletes the contact row. In `packages/db/prisma/schema.prisma`, `Email.contact` and `Event.contact` are `onDelete: Cascade` (so are the contact's segment memberships, workflow runs and throttle claims), so the contact's email records and events go with it. **Gap in the docs, not the code:** the data-retention page says email metadata is "never removed" and says nothing about contact deletion. Campaign counters are plain numbers and probably don't change (we send no campaigns). Not verified: the hosted service runs the same code, and nothing else (a webhook arriving after the delete) recreates a record. Ask Plunk to confirm in writing with the DPA request (legal@useplunk.com) **[ATTORNEY]**.

**What we do.** Interim, pending attorney review; owner decision 2026-12-15 (24 months).

| When | What | Code |
|---|---|---|
| Before every Plunk send | The recipient's address (lowercased) is recorded in `email_contact` with the send time. Recorded first, so a contact never exists without a row | `trackedSender` / `recordEmailContact`, `packages/db/src/access/emailContacts.ts` (the verification email, retention warnings, withdrawal reminders) |
| Whole-account deletion (SS-165) | The parents' rows are marked `delete_requested_at` in the deletion's own batch, before the parent rows go. Not while the family is on legal hold: the deletion itself waits | `emailContactDeletionStatement`, `accountDeletion.ts` |
| Each night (the retention sweep, 08:17 UTC) | The `email-contacts` rule finds the contact (`GET /contacts?search=<address>`, exact match kept) and deletes it (`DELETE /contacts/:id`; 404 counts as done), then the row. Due: a deleted account's address, an address no parent account has any more (an unfinished sign-up deleted), or one with no email for 24 months (`retentionPeriods.emailContactIdleDays`). Families on legal hold keep theirs. A row emailed within the last hour waits for the next night (`emailContactSettleMs`), so a send still in flight can't recreate a contact after its row is gone | `deleteEmailContacts` (`retention.deleteEmailContacts`, the retention job only), `workers/jobs/src/handlers/retention.ts` |
| A failed Plunk call | The row stays (`attempts`, `last_error_code`), the rule fails, so the sweep retries (3 times) and then dead-letters with an alert; the next night tries again. Rows due while Plunk is switched off also fail the rule | as above |

A deleted account's contact goes the night after the deletion. An active family loses nothing: Plunk recreates the contact on the next send. The parent record row is `parent_email_contacts` in `parentRecordSchedule` (`packages/policy/src/retention.ts`), not in the children's schedule, so the direct notice doesn't change; it belongs in the online notice once that covers parent records.

The `email_contact` row is itself personal information (the parent's address): it lives only until the Plunk contact is gone, and in the D1 backups for up to 30 days after.

## Turning email on (owner)

Nothing here is done yet. No Plunk account, project, key or sending domain exists.

1. **Create the Plunk account** at useplunk.com, and one **project per environment** (dev, staging, production), so keys, contacts and suppression lists never mix.
2. In each project, **Settings → Tracking → Disabled**.
3. **Verify the sending domain** in each project (Domains): add the 3 DKIM CNAMEs, the SPF TXT record (merge it into an existing SPF record rather than adding a second) and the bounce MX record that Plunk shows; DMARC is recommended. This needs a domain or subdomain we control, for example `mail.<brand domain>` (the brand domain waits on SS-47).
4. **Create a secret key** in each project with the **Custom** template: `emails: write` (sending) and `contacts: write` (finding and deleting contacts, SS-180), nothing else, limited to that sending domain ([API keys](https://docs.useplunk.com/api-keys)). Without `contacts: write` the nightly `email-contacts` rule fails with `API_KEY_PERMISSION_DENIED` and alerts.
5. **Request the countersigned DPA** from legal@useplunk.com, and pass this page to the attorney.
6. **Set the secrets** for each environment, from `apps/web` and from `workers/jobs`:
   ```
   wrangler secret put PLUNK_SECRET_KEY --env <dev|staging|production>
   wrangler secret put EMAIL_FROM --env <dev|staging|production>
   ```
   Production: only after the attorney has reviewed the terms (SS-180, contact deletion, is in). Staging: synthetic test inboxes only.
7. Check the next nightly sweep: `retention.warning_email.skipped` and `retention.reminder.skipped` stop, and parent sign-up stops answering 503.

## Where the code is

| Path | What |
|---|---|
| `packages/email/src/plunk.ts` | The Plunk adapter (`createPlunkSender`) |
| `packages/email/src/config.ts` | `readEmailConfig`: the two settings, fail closed when half set |
| `packages/email/src/contacts.ts` | `createPlunkContacts`: find and delete a parent's Plunk contact (SS-180) |
| `packages/db/src/access/emailContacts.ts` | The `email_contact` outbox: `trackedSender`, the account-deletion statement and `deleteEmailContacts` (SS-180) |
| `apps/web/lib/email.ts` | The web app's sender per environment |
| `workers/jobs/src/email.ts` | `mailerFor(env)` / `emailSenderFor(env)` for the retention rules |
