# packages/email/CLAUDE.md

Transactional email to parents (SS-170): the Plunk adapter behind the `EmailSender` interface, and reading its two settings from a Worker's env. Used by the web app's account email (`apps/web/lib/email.ts`) and the jobs Worker's retention emails (`workers/jobs/src/email.ts`). The root `CLAUDE.md` rules apply here in full. Provider decision, settings, the vendor terms check and the owner's set-up steps: [docs/email.md](../../docs/email.md).

## Layout

| Path | What |
|---|---|
| `src/plunk.ts` | `createPlunkSender`: one `POST /v1/send` per email, bearer secret key, HTML body, `subscribed: false`, a timeout, typed errors |
| `src/contacts.ts` | `createPlunkContacts` (SS-180): find a parent's contact by address (`GET /contacts?search=`, exact match) and delete it (`DELETE /contacts/:id`, 404 is done), which deletes its email and event records too. Typed `EmailContactError` |
| `src/config.ts` | `readEmailConfig`: `PLUNK_SECRET_KEY` and `EMAIL_FROM`. Both unset: off. Half set or invalid: `EmailConfigError` |
| `src/errors.ts` | `EmailSendError` (status, code, retryable) and `EmailConfigError` (which setting). Never an address, subject, body or key |
| `src/index.ts` | Exports, `emailTransportFor(settings)` and `emailContactsFor(settings)` |
| `test/plunk.test.ts`, `test/contacts.test.ts` | The sender and the contact deleter against a fake `fetch` |

## Rules

- **No child content, ever.** Emails go to the parent's own address only. The message copy lives with its sender (packages/db) and must not name a child, a book or anything a child made. This adapter adds one fixed thing to the message, our logo as an inline picture (SS-223, `src/logo.generated.ts`), the same for everyone and never a link to a server: no Plunk `data` fields (they'd be stored on the contact), no extra headers, no other attachments. Plunk screens a sample of outgoing email with an AI model as its own controller (docs/email.md), which is another reason.
- **No real Plunk calls in tests or CI.** `fetch` is injected; tests pass a fake. CI has no key.
- **No logging here.** Callers log error names and codes (`EmailSendError.code`), never `message.to`.
- **Secrets only through `wrangler secret`.** Never commit a key, and never put one in a test (tests use `sk_plunk_synthetic…`).
- **Every Plunk recipient is tracked (SS-180).** The Plunk sender carries `provider: "plunk"`, and the senders in packages/db record the address in `email_contact` before each send (`trackedSender`), so the nightly `email-contacts` rule can delete the contact. A new provider that keeps contacts needs the same, and a new call site must send through `trackedSender`.
- **Fail closed or fail safe, never half on.** Both settings or neither; anything else throws `EmailConfigError` so it alerts.
- A new provider or a new kind of email needs a terms check first (Legal Workplan §2.4/§2.8) and an update to docs/email.md and the `parent_email` row in `packages/policy/src/disclosures.ts`.

## Commands (run from the repo root)

| Task | Command |
|---|---|
| Tests | `npm test --workspace packages/email` |
| Lint / typecheck | `npm run lint` / `npm run typecheck` |
