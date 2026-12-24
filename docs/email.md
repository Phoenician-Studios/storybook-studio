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
- What we send: the parent's address, the sender (`Storybook Studio <EMAIL_FROM>`), the subject and the HTML body, with `subscribed: false`, and our logo (below). Nothing else: no `data` fields (Plunk would store them on the contact), no headers, no other attachments. `packages/email/test/plunk.test.ts` fails if the request grows.
- **The logo (SS-223)** opens every email. It is one fixed PNG, the same for everyone, carried inside the message as an inline attachment (`contentId`, `<img src="cid:logo">`), never a link to our server: a hosted picture would tell us when an email is opened, and wouldn't load from staging, which is behind Cloudflare Access. A mail app that holds back pictures shows "Storybook Studio" instead. `scripts/generate-brand-logo.mjs` makes it from `apps/web/public/brand/logo.svg`.
- **No child content in any email.** The copy is fixed (packages/db `retention/warnings.ts`, `auth/email.ts`, `turns.ts`): no nicknames, book titles, drawings or story text. The parent signs in to see which draft. `workers/jobs/src/handlers/retention.authz.test.ts` checks the request bodies.
- One attempt per send, 10-second timeout. A failure throws `EmailSendError` (status and code only, never an address). The retention rules then fail, so the sweep retries and alerts; an unsent warning stays in the outbox and goes the next night. No `Idempotency-Key`: Plunk's docs don't say whether a failed request claims the key, so a retry could be refused and the warning silently lost. The cost is a possible duplicate email after an ambiguous failure.
- No real Plunk call in tests or CI: every test injects a fake `fetch`.

## Settings

Two Worker secrets per environment, on **both** Workers. Never commit a value, and never paste one in chat, Jira or a PR.

| Name | What | Set with |
|---|---|---|
| `PLUNK_SECRET_KEY` | A **secret** key (`sk_…`) from the Plunk project. Not a public key (`pk_…`). A different key per environment (one shared project, see [Turning email on](#turning-email-on-owner)) | `wrangler secret put PLUNK_SECRET_KEY --env <dev\|staging\|production>`, from `apps/web` and again from `workers/jobs` |
| `EMAIL_FROM` | The sender address, on a domain verified in that Plunk project, for example `hello@mail.<domain>`. Not secret; kept as a secret so turning email on needs no code change | `wrangler secret put EMAIL_FROM --env <env>`, from `apps/web` and from `workers/jobs` |

| State | Web app | Jobs Worker |
|---|---|---|
| Both unset (today: dev and production) | Local: the `.dev-outbox/` files. Deployed: no sender, so sign-up fails closed (503) | No mailer: the rules skip and log `retention.reminder.skipped` / `retention.warning_email.skipped` (`reason: "email_not_configured"`); warnings wait in the outbox and on the dashboard; deletions still run on time |
| Both set and valid (staging has both set) | Plunk (local keeps the outbox) | Plunk: the outbox drains on the next sweep |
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

**One project, one sending domain, a key per environment** (owner decision, SS-195, 2026-12-20; it replaces the earlier "one project per environment"). The Plunk project "Storybook Studio" sends from `storybookstudio.digital` for dev, staging and production. What the environments then share: the contact list, the suppression list and the email records. Two effects to know:

- A staging contact is deleted by staging's nightly `email-contacts` rule on staging's own schedule, even if production emailed the same address. Plunk recreates the contact on production's next send, so only that address's older email records go early. Only a team member's test inbox can be in both.
- An address that bounces or complains on staging is suppressed for production too.

Staging's contacts and email records can be cleared in Plunk before go-live.

State on 2026-12-23: the account and project exist, the domain's DNS records are in the `storybookstudio.digital` Cloudflare zone, and **staging has both secrets on both Workers**. Dev and production have neither; production waits for the attorney's review of the terms (step 6).

1. **Create the Plunk account** at useplunk.com and the project.
2. In the project, **Settings → Tracking → Disabled**.
3. **Verify the sending domain** in the project (Domains): add the 3 DKIM CNAMEs, the SPF TXT record (merge it into an existing SPF record rather than adding a second) and the bounce MX record that Plunk shows; DMARC is recommended. The domain's DNS is in the `storybookstudio.digital` Cloudflare zone.
4. **Create a secret key** for each environment with the **Custom** template: `emails: write` (sending) and `contacts: write` (finding and deleting contacts, SS-180), nothing else, limited to that sending domain ([API keys](https://docs.useplunk.com/api-keys)). Without `contacts: write` the nightly `email-contacts` rule fails with `API_KEY_PERMISSION_DENIED` and alerts.
5. **Request the countersigned DPA** from legal@useplunk.com, and pass this page to the attorney.
6. **Set the secrets** for each environment, from `apps/web` and from `workers/jobs`:
   ```
   wrangler secret put PLUNK_SECRET_KEY --env <dev|staging|production>
   wrangler secret put EMAIL_FROM --env <dev|staging|production>
   ```
   Production: only after the attorney has reviewed the terms (SS-180, contact deletion, is in). Staging: synthetic test inboxes only.
7. Check the next nightly sweep: `retention.warning_email.skipped` and `retention.reminder.skipped` stop, and parent sign-up stops answering 503.

## Cloudflare Email Service: alternative under review (SS-194)

**This is a review, not a change of provider.** **Owner decision, 2026-12-20: stay with Plunk.** The provider is still Plunk (above), and no switch ticket exists. The decision is recorded on SS-194. This section stays as the record of the check, for when the question is looked at again. No code, vendor or setting changes here.

Cloudflare Email Service (its outbound half is called Email Sending) sends from a Worker through a `send_email` binding, with no API key, and would keep parents' addresses with the vendor that already hosts the app.

This is an AI-researched check, **not legal advice**, of the pages below, read 2026-12-20. Where a source is silent the table says **not stated** and the point is in [Open questions](#open-questions-ss-194); nothing here is written from memory of older terms. A licensed attorney must review it before it is relied on. **[ATTORNEY]**

### Sources

| Source | Version shown on the page |
|---|---|
| [Self-Serve Subscription Agreement](https://www.cloudflare.com/terms/) ("Agreement") | No date on the current text. It says an [updated version](https://www.cloudflare.com/terms-update/) takes effect January 15, 2027; both were read |
| [Service-Specific Terms, Developer Platform](https://www.cloudflare.com/service-specific-terms-developer-platform/), section "Cloudflare Email Service" ("Email terms") | Last updated December 14, 2026 |
| [Data Processing Addendum](https://www.cloudflare.com/cloudflare-customer-dpa/) ("DPA") | Version 6.4, effective April 3, 2026 |
| [Privacy Policy](https://www.cloudflare.com/privacypolicy/) | Effective November 4, 2025; an [updated version](https://www.cloudflare.com/privacypolicy-update/) takes effect January 15, 2027 |
| [Sub-processors for Cloudflare services](https://www.cloudflare.com/gdpr/subprocessors/cloudflare-services/) | Last updated October 1, 2025 |
| Email Service docs: [pricing](https://developers.cloudflare.com/email-service/platform/pricing/), [limits](https://developers.cloudflare.com/email-service/platform/limits/), [suppression lists](https://developers.cloudflare.com/email-service/concepts/suppressions/), [managing suppressions](https://developers.cloudflare.com/email-service/configuration/suppressions/), [activity log](https://developers.cloudflare.com/email-service/observability/logs/), [metrics](https://developers.cloudflare.com/email-service/observability/metrics-analytics/), [domains](https://developers.cloudflare.com/email-service/configuration/domains/), [send bindings](https://developers.cloudflare.com/email-service/configuration/send-bindings/), [Workers API](https://developers.cloudflare.com/email-service/api/send-emails/workers-api/), [FAQ](https://developers.cloudflare.com/email-service/reference/faq/), [changelog](https://developers.cloudflare.com/email-service/platform/changelog/) | Read through Cloudflare's documentation search, so as excerpts, not always whole pages |

### Vendor terms check (interim, pending attorney review) **[ATTORNEY]**

Same questions as the Plunk table above. Plunk's column is a summary of that table, not new research.

| Question | What Cloudflare's terms and docs say | Compared with Plunk | Assessment |
|---|---|---|---|
| Who is the vendor | Cloudflare, Inc., San Francisco. California law; disputes go to binding arbitration, with a class-action waiver (Agreement §13, §17). Already our host for the app, database, files and feature flags | A sole trader in Belgium | Better on continuity, and no new vendor: parents' addresses stay with a company that already has them |
| Is it a beta product | The changelog says "Email Sending is now in public beta" (2026-04-16). No later entry that we read says it is generally available, and the Email terms don't use the word beta. The Agreement's §5: "Beta Services are intended for testing purposes only"; Cloudflare "may discontinue, suspend, or remove Beta Services (including any of Customer Content stored as part of the Beta Services) ... at any time"; and "Notwithstanding Section 12, we will have no liability for any harm or damage arising out of or in connection with any Beta Services." The January 2027 text adds that beta services are accepted "AS IS", with no liability "including loss of customer data" | Not a beta product | **The main risk.** Whether §5 applies to Email Sending today is **not stated**. If it does, the service is for testing only, with no liability and no promise it continues, which is a poor fit for emails we must send (verification, the warnings before a deletion). Ask Cloudflare **[ATTORNEY]** |
| Use of our data | Cloudflare gets a licence to Customer Content "to the extent necessary to provide the Services" (Agreement §2.5.1). As our processor it will "only process Personal Data for the limited and specified business purpose of providing the Services" and on our written instructions (DPA §3.1(a)) | The same in substance | OK |
| Sale, advertising, training | For personal data it processes for us under the CCPA, Cloudflare "will not 'sell' or 'share' such Personal Data" and will not use it for other purposes (DPA §3.3). No clause permits training on Customer Content, and none expressly forbids it for Email Service. The sentence "Cloudflare does not reference or use any Customer Content except as needed to provide the Services" is in the Developer Platform section, whose heading lists Workers, D1, R2, Queues and others but not Email Service. Separately, Cloudflare owns "Network Data" (what it derives from "server, network or traffic data") and may use it to develop and improve its services (Agreement §2.5.5); the January 2027 text adds "Threat Intelligence Data". Whether email metadata or scanning results count as either is **not stated** | No sale, no advertising; no training clause either way | OK for parent email. Ask for an express no-training statement for Email Service, and whether email metadata is Network Data **[ATTORNEY]** |
| Content screening of outgoing email | "Cloudflare may use automated tools to scan the content of emails (including headers, body, and attachments) to detect malware, phishing, and spam. You acknowledge and consent to this scanning." Cloudflare may reject or drop a message "in our sole discretion" (Email terms). **Not stated:** whether every email or a sample is scanned, whether an AI model is used, whether a third party does it, whether scanned content is kept, and whether Cloudflare acts as our processor or on its own account when it scans | A sample goes to a third-party AI model through OpenRouter, with Plunk as an independent controller | Probably better (no third party is named), but not established. The same condition holds either way: no child content in any email. Mention the scanning in our privacy notice **[ATTORNEY]** |
| Where data is stored | **Not stated** for Email Service, in the terms or the docs we read. The DPA expects processing outside the EEA and relies on the Data Privacy Framework and SCCs (DPA §6). The Data Localization Suite is an Enterprise add-on; whether it covers Email Service was not checked | EEA (Germany, Sweden) | For US families, data staying with a US company is simpler than Plunk's US-to-EU transfer, but the location is unknown. Ask |
| Subprocessors | Third parties on the list: Slack, Zendesk and Salesforce (support); Google and Oracle ("Cloudflare Developer Platform"); AWS (Cloudflare Email Security, a different product); several AI companies (Workers AI and AI Gateway only); and Cloudflare group companies. Email Service is not named. New subprocessors are added to the list 30 days ahead; we have 10 days to object (DPA §4.4) | Hetzner, AWS (EU), Shipmail; 30 days' email notice | **Not stated** whether Google or Oracle handle Email Service data. The list is over a year old and older than the product's beta. Notice is by a web page, not an email to us. Ask |
| DPA | Yes: incorporated into the Agreement by reference (§6.1), nothing to sign. GDPR terms, SCCs, UK and Swiss addenda, and US state privacy laws by name (CCPA/CPRA, Virginia, Colorado, Utah, Connecticut) with the no-sell, no-share commitment (DPA §1.1(r), §3.3). No COPPA language. The DPA doesn't mention beta services | A GDPR DPA with no US state-law terms | Better US coverage than Plunk's. No child information would reach the service, so the lack of COPPA terms matters less; the attorney should confirm, and confirm the DPA covers a beta service **[ATTORNEY]** |
| Retention | See [Retention at Cloudflare](#retention-at-cloudflare-ss-194). At the end of the contract Cloudflare deletes or returns personal data at our choice (DPA §3.1(i)); the DPA's stated period is until the agreement ends or processing "is no longer necessary" (Annex 1) | Email metadata kept indefinitely unless we delete each contact (SS-180) | Better if the docs are complete: about 7 days for the body (can be turned off), 31 days for metadata, no contact records. The terms give no number, only the docs do |
| Security | ISO/IEC 27001, SOC 2 Type II and PCI DSS audits; encryption, access control and logging (DPA Annex 2). Breach notice "without undue delay", with no number of hours (DPA §3.1(e)). Audit by report; an on-site audit only where the SCCs apply (DPA §5). The Agreement itself promises only "security procedures" and says Cloudflare "cannot guarantee" them (§6.2). The binding needs no API key, so there is no email secret to leak | TLS, per-project keys, ISO 27001 data centres; breach notice within 48 hours | OK. Stronger audit evidence than Plunk; a vaguer breach deadline |
| Children | Nothing about recipients' age in the pages read. The acceptable-use rules forbid child sexual exploitation content (Agreement §2.7) | The same in substance | No conflict: we send only to parents, and no child data |
| Tracking | **Not stated.** The docs we read describe no open or click tracking, and no setting for it | A project setting we must set to Disabled | Confirm that Cloudflare adds no tracking pixel and rewrites no links. Our emails must carry none |
| Allowed use | Only "Transactional Emails": messages "sent in response to a specific customer interaction to facilitate an agreed-upon transaction or update such customer". No unsolicited messages. We must follow mailbox providers' guidelines and CAN-SPAM (Email terms). The FAQ: "Can I use Email Service for marketing emails? No. Email Service supports transactional email only." | Marketing email is a normal use of Plunk | Fits our account and retention emails. Does not fit launch news: see [the waitlist's launch-news email](#the-waitlists-launch-news-email-ss-194) |
| Suspension | Cloudflare may put an account under "Review", throttle it, keep a new account in a "Sandbox" with "restricted volume and limited destination addresses", and drop messages at its discretion (Email terms). It may suspend or end any account "at any time, with or without notice for any reason or no reason at all" (Agreement §8) | A high-confidence abuse flag can pause a project | Both can stop our email without notice. With Cloudflare the same clause covers the whole app, which is true today whichever email provider we use |
| Liability | Capped at "the amounts you have paid to Cloudflare to access and use the service in the 12 months prior to the claim" (Agreement §12). **None at all** for beta services (§5) or free services (§2.6). We indemnify Cloudflare for our use of the service (§10.2). No uptime promise for this product was found; the service "is for routing and transmission" and Cloudflare is "not responsible for the loss of any data resulting from failed deliveries" (Email terms) | The greater of 12 months' fees or EUR 100 | **Not better than Plunk.** The cap is what we pay (a few dollars a month for email), with no floor, and nothing if the service counts as beta. A larger vendor, but not a larger promise **[ATTORNEY]** |

### Retention at Cloudflare (SS-194)

What the docs say Cloudflare keeps for each email, read 2026-12-20. The legal terms give no retention periods for Email Service; these come from the product docs, which can change without notice.

| Data | What is kept, and for how long | Can we delete it |
|---|---|---|
| Body (HTML, text, headers, attachments) | Only when **Email preview** is on for the sending domain: "Previews cover messages sent while the setting is turned on and are retained for about seven days." New sending domains have it "turned on automatically". With it off, whether the body is stored at all after delivery is **not stated**; the Email terms say Cloudflare "does not provide durable storage" | Turn the setting off per sending domain. No API to delete one preview is described |
| Recipient, sender, subject, message ID, delivery status | In the activity log (the dashboard shows up to 30 days) and the `emailSendingAdaptive` analytics dataset, whose per-event fields are `from`, `to`, `subject`, `messageId`, `sessionId` and `errorDetail`. "Metrics can be queried (and are retained) for the past 31 days." Whether Cloudflare keeps other copies (abuse or reputation records, backups) longer is **not stated** | No delete is described. It expires after 31 days, if the docs are complete |
| Contacts | None. The docs describe no contact or audience records | Nothing to delete |
| Suppression list | The recipient's address, a reason and a scope. Created by Cloudflare after a spam complaint (no expiry), a hard bounce (7 days, or no expiry when the mailbox or domain doesn't exist) or a soft bounce (24 hours). We can add entries too | Yes, in the dashboard or by API (list by `email`, then delete), with an API token that has `Email Sending Write`. Not when an entry's `read_only` is true: those are Cloudflare-managed and need a support request |
| Event subscriptions (Queues) | Optional: delivery events with the recipient's address, sent to a queue of ours | We would not turn it on |
| At the end of the contract | Deleted or returned at our choice (DPA §3.1(i)) | On request |

**What would replace the SS-180 contact-deletion job.** Most of it would go:

- There are no contacts, and the docs say message metadata is gone after 31 days and the body after about 7 (or is never previewable, with Email preview off). So the 24-month rule and the nightly Plunk calls would have nothing to delete, **if** Cloudflare confirms the docs describe everything it keeps.
- What remains is the **suppression list**: an address that bounced or complained stays there with no expiry, after the account is deleted too. A smaller rule could look up a deleted account's address and delete its suppression entries. That needs a Cloudflare API token on the jobs Worker, so one secret comes back. It also has a cost: deleting a complaint entry lets us email that address again if the person signs up again. Whether to delete these entries, and when, is an owner decision **[ATTORNEY]**.
- The `email_contact` table and `trackedSender` exist only because Plunk keeps a contact per address. With Cloudflare they would either go, or be kept as the list of addresses whose suppression entries to clear.
- Set **Email preview off** on every sending domain, so no body is stored. This replaces "Tracking: Disabled" as the setting the owner must not forget.

### The waitlist's launch-news email (SS-194)

**Our reading: Cloudflare's terms do not allow it.** **[ATTORNEY]**

- The Email terms allow only "Transactional Emails", defined as messages "sent in response to a specific customer interaction to facilitate an agreed-upon transaction or update such customer". The FAQ says marketing email is not supported.
- Launch news goes to people who asked for it and confirmed by double opt-in, so it is not "unsolicited". But it is an announcement to a list, sent weeks or months later, not a reply to an interaction; [waitlist.md](waitlist.md) already calls it marketing email.
- The waitlist's **confirmation** email and the "already on the waitlist" email are replies to a form the person just sent. They fit.
- Verification, turn notices, withdrawal reminders and the warnings before a deletion are account emails to our own customers. They appear to fit "update such customer"; the reminders and warnings are sent on a schedule, not in reply to a click, so the attorney should confirm.

So a switch would not cover launch news. That email would need a second provider (Plunk could stay for it alone), or Cloudflare's written confirmation that one launch announcement to a confirmed list is allowed. Launch news isn't built yet and needs its own review whichever provider sends it.

### Limits, cost and sender domain (SS-194)

| Topic | What the docs say | For us |
|---|---|---|
| Plan | Sending to any recipient "requires the Workers Paid plan". On Workers Free, only to verified destination addresses in our own account | Production needs Workers Paid (a minimum of $5 a month for the account). The free tier is enough to test with our own inboxes |
| Price | "3,000 included per month, then $0.35 per 1,000 emails", per account. Emails that hard-bounce count; sends blocked by the suppression list don't | 10,000 emails in a month would cost about $2.45 on top of the plan. The 3,000 are per account, so environments in one account share them |
| Daily limit | "New accounts start with a conservative daily quota and scale up over time based on your sending behavior, deliverability rates, and account standing." **No number is given.** Over the limit, the binding throws `E_DAILY_LIMIT_EXCEEDED`. An increase is requested in the dashboard (Settings → Limits) | A launch-day risk: sign-up verification emails could hit an unknown cap, and sign-up would fail. Ask for the number and request an increase before launch |
| Sandbox | New accounts may start with "restricted volume and limited destination addresses" (Email terms) | Ask how an account leaves it, and how long that takes |
| Per message | 50 recipients, 25 MiB, subject up to 998 characters | No constraint for us: one recipient, a small HTML body |
| Sender domain | "You must be using Cloudflare DNS to use Email Service." Onboarding a domain adds the records itself: MX and an SPF TXT on `cf-bounce.<domain>`, a DKIM TXT on `cf-bounce._domainkey.<domain>`, and a DMARC TXT on `_dmarc.<domain>` (`v=DMARC1; p=reject;`) only if none exists. The sending records are locked. A subdomain such as `mail.<domain>` is onboarded as its own sending domain | The brand domain (SS-47) would have to use Cloudflare DNS. Then setup is a few clicks, simpler than Plunk's manual records. If anything else sends mail for the same domain, start DMARC at `p=none` |
| Binding | `send_email` in the Wrangler config; `allowed_sender_addresses` can limit which addresses a Worker sends from. In `wrangler dev` the binding is simulated and sends nothing unless `remote` is true | Limit each Worker to our one sender address. Never set `remote: true` |
| Suppressed recipients | By default a send to a suppressed address throws `E_RECIPIENT_SUPPRESSED` | The adapter must treat this as "not sent, don't retry", or one bounced address would fail a retention rule every night |

### What a switch would change (SS-194)

Nothing below is done or started. It is the list a switch ticket would work from.

| Area | Files and settings | Change |
|---|---|---|
| Adapter | `packages/email/src/` | A second adapter beside `plunk.ts` that calls the binding's `send({ from, to, subject, html, text })`. Cloudflare takes our plain-text part, which Plunk derives itself. `config.ts`, `index.ts` (`emailTransportFor`, `emailContactsFor`) and `types.ts` (`provider?: "plunk"`) assume one provider, an API key and `fetch`; they would take a binding. New request-shape and error tests beside `test/plunk.test.ts`; `contacts.ts` and its test go or change (see Retention) |
| Bindings | `apps/web/wrangler.jsonc`, `workers/jobs/wrangler.jsonc` | A `send_email` binding on **both** Workers, at the top level and in each of the three environments, with `allowed_sender_addresses`. `npm run check:worker` would then cover it |
| Wiring | `apps/web/lib/bindings.ts`, `apps/web/lib/email.ts`, `workers/jobs/src/runtime.ts`, `workers/jobs/src/email.ts` | Pass the binding in place of `PLUNK_SECRET_KEY`. Keep the local `.dev-outbox/` and the fail-closed states |
| Settings | `PLUNK_SECRET_KEY`, `EMAIL_FROM`; both `.dev.vars.example` files | `PLUNK_SECRET_KEY` goes (set on staging since this review, so its key would be revoked in Plunk). `EMAIL_FROM` stays and could become a plain variable. Today "both unset" means email is off; a binding is always present, so `EMAIL_FROM` alone (or a flag) would have to be the switch. A Cloudflare API token returns as a jobs Worker secret only if we clear suppression entries |
| Retention | `packages/db/src/access/emailContacts.ts`, `accountDeletion.ts`, `packages/db/src/schema/enums.ts` (`emailContactProviders`) and `retention.ts` with a migration, `workers/jobs/src/handlers/retention.ts` (the `email-contacts` rule), `packages/policy/src/retention.ts` (`parent_email_contacts`, `emailContactIdleDays`), `packages/policy/src/actions.ts` (`retention.deleteEmailContacts`), and their tests | Removed, or reduced to clearing suppression entries. Deletion code with authorization tests: tests first, as CLAUDE.md asks |
| Disclosures | `packages/policy/src/disclosures.ts` (`parent_email`: its `recipient` names Plunk), `apps/web/lib/consent/notice.ts` | The row would name Cloudflare, or fold into the hosting row. That changes the table the direct notice renders, so `directNotice.version` goes up (today `direct-notice-2026-12-interim-17`) and families who agreed to an older version are asked again on `/consent` ([consent.md](consent.md)). Before launch that costs nothing; after launch it is a reason not to switch casually **[ATTORNEY]** |
| Privacy notice | `/privacy` (renders the same tables) and its parent-record wording | Drop the EU transfer and the third-party AI screening; add Cloudflare's automated scanning for malware, phishing and spam, and the new periods |
| Docs | This page, [product-plan.md](product-plan.md) (§7 and open question 10), [environments.md](environments.md), [auth.md](auth.md), [retention.md](retention.md), [privacy-dashboard.md](privacy-dashboard.md), [background-jobs.md](background-jobs.md), [waitlist.md](waitlist.md), [feature-flags.md](feature-flags.md), the root `CLAUDE.md` stack table, the `CLAUDE.md` files in `packages/email`, `packages/db`, `packages/policy`, `apps/web` and `workers/jobs`, and the Legal Workplan in Confluence (§2.4, §2.8) | Name the new provider, its terms check and its settings |
| Owner setup | Cloudflare dashboard | Workers Paid; the sending domain on Cloudflare DNS and onboarded; Email preview off; a limit increase before launch. No Plunk account, projects, keys or DKIM records |

### Recommendation (interim, not legal advice) **[ATTORNEY]**

**Stay with Plunk as the decided provider for now, and look again when Email Sending is generally available or Cloudflare answers the questions below.** The owner decided to stay with Plunk on 2026-12-20.

Why Cloudflare is attractive:

- No new vendor. Parents' addresses stay with our host, a large company, under a DPA that names US state privacy laws.
- Less data kept, by default: no contact records, metadata for 31 days, the body for about 7 days or not at all. Most of the SS-180 job would go.
- No third party is named for content screening, and there is no API key to protect.

Why not yet:

1. **Beta terms.** If Email Sending is still a beta service under the Agreement, it is "for testing purposes only", Cloudflare owes nothing if it fails, and it can be withdrawn at any time. The verification email and the warnings before a deletion are emails we must be able to send.
2. **Transactional only.** Launch news would need a second provider anyway.
3. **Liability is not better.** One of the reasons to look was Plunk's low cap; Cloudflare's is the fees we pay, and nothing for a beta.
4. **Too much is not stated:** where email data is stored, who scans it and how, which subprocessors touch it, the starting daily limit, and whether the docs' retention periods are everything Cloudflare keeps.

Waiting cost nothing at the time of this review, and `EmailSender` keeps a later switch small. (Since then Plunk has been set up on staging, see [Turning email on](#turning-email-on-owner).) If the owner prefers to switch now, the conditions would be: Cloudflare's written answers on the beta terms and on storage and scanning; Email preview off; no child content in any email (already true and tested); a limit increase before launch; and launch news kept off Cloudflare.

Points for the attorney: whether the beta clause applies and whether the DPA covers a beta service; the liability position; the lack of an express no-training term for Email Service and the Network Data clause; automated scanning with the processor or controller role not stated; whether reminders and deletion warnings are "Transactional Emails"; whether launch news can go through the service at all; whether changing the email provider is a material change to the direct notice; and whether to clear suppression entries when an account is deleted.

### Open questions (SS-194)

For Cloudflare (support, or the account team):

1. Is Email Sending still a "Beta Service" under §5 of the Self-Serve Subscription Agreement? If so, do the DPA and the §12 liability terms apply to it, and when is general availability planned?
2. Where are email content and metadata processed and stored? Can it be kept in the US?
3. The content scanning: every message or a sample? Is an AI model used? Does any third party receive content? Is scanned content kept, and for how long? Is Cloudflare our processor when it scans?
4. Do the sub-processors listed for "Cloudflare Developer Platform" (Google, Oracle) handle Email Service data?
5. Is Customer Content sent through Email Service used to train or improve models? Are email metadata and scanning results "Network Data" or "Threat Intelligence Data"?
6. Beyond the 31-day analytics data and the 7-day preview, what does Cloudflare keep for each email (abuse and reputation records, backups), and for how long? With Email preview off, is the body stored at all?
7. Can log entries for one recipient be deleted on request, before 31 days?
8. What creates a `read_only` suppression entry, and how do we get one removed for a deleted account?
9. Does the service add open or click tracking, or change links or content in any way?
10. What is the starting daily sending limit, how does an account leave the sandbox, and how long does a limit increase take?
11. Is one launch announcement to a double opt-in waitlist a "Transactional Email"?

For the owner:

1. Switch or stay: **decided 2026-12-20, stay with Plunk.**
2. Will the brand domain (SS-47) use Cloudflare DNS? Email Service needs it, so this matters only if the question is reopened.
3. If we ever switch: does launch news stay on a second provider, and do we clear suppression entries when an account is deleted?

Not read for this check: Cloudflare's Enterprise agreement (we are self-serve), the Data Localization Suite docs, the status page and any uptime record, and the full text of each docs page (the documentation search returns excerpts).

## Where the code is

| Path | What |
|---|---|
| `packages/email/src/plunk.ts` | The Plunk adapter (`createPlunkSender`) |
| `packages/email/src/config.ts` | `readEmailConfig`: the two settings, fail closed when half set |
| `packages/email/src/contacts.ts` | `createPlunkContacts`: find and delete a parent's Plunk contact (SS-180) |
| `packages/db/src/access/emailContacts.ts` | The `email_contact` outbox: `trackedSender`, the account-deletion statement and `deleteEmailContacts` (SS-180) |
| `apps/web/lib/email.ts` | The web app's sender per environment |
| `workers/jobs/src/email.ts` | `mailerFor(env)` / `emailSenderFor(env)` for the retention rules |
