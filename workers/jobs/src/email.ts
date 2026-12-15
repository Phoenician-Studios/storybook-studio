import type { EmailSender } from "@storybook-studio/db/access";
import { emailContactsFor, emailTransportFor, type EmailContactDeleter, type FetchLike } from "@storybook-studio/email";
import type { Env } from "./runtime";

// How the jobs Worker emails parents (SS-66 withdrawal reminders, SS-115
// retention warnings), through the same `EmailSender` abstraction as the web
// app's account email (apps/web/lib/email.ts). The provider is Plunk (SS-170,
// packages/email), turned on per environment by two Worker secrets:
// PLUNK_SECRET_KEY and EMAIL_FROM (docs/email.md).
//
// Both unset (today, everywhere): no mailer. The reminder and warning rules
// fail safe: they send nothing, log `retention.reminder.skipped` /
// `retention.warning_email.skipped`, warnings wait in the outbox and the
// deletions still run on time. Half set or invalid: EmailConfigError, which
// fails the rule, so the sweep retries and alerts.

/**
 * How a job sends one email to a parent (SS-115): the warnings before a
 * retention deletion and the withdrawal reminders. Structurally the same as
 * the web app's `EmailSender`, so one provider adapter serves both. The
 * retention warnings wait in a durable outbox (`retention_warning.emailed_at`)
 * until they're sent, and are shown on the parent dashboard meanwhile.
 */
export type Mailer = EmailSender;

/** The mailer for this environment, or undefined where email is off. */
export function mailerFor(env: Env, fetchImpl?: FetchLike): Mailer | undefined {
  return emailSenderFor(env, fetchImpl);
}

/** The sender for this environment, or undefined where email is off. Throws EmailConfigError when half set or invalid. */
export function emailSenderFor(env: Env, fetchImpl?: FetchLike): EmailSender | undefined {
  return emailTransportFor({ PLUNK_SECRET_KEY: env.PLUNK_SECRET_KEY, EMAIL_FROM: env.EMAIL_FROM }, fetchImpl === undefined ? {} : { fetch: fetchImpl });
}

/**
 * The Plunk contact deleter for this environment (SS-180), or undefined where
 * email is off. Same two secrets as the sender; the key needs `contacts:
 * write` as well as `emails: write` (docs/email.md). Throws EmailConfigError
 * when half set or invalid.
 */
export function contactDeleterFor(env: Env, fetchImpl?: FetchLike): EmailContactDeleter | undefined {
  return emailContactsFor({ PLUNK_SECRET_KEY: env.PLUNK_SECRET_KEY, EMAIL_FROM: env.EMAIL_FROM }, fetchImpl === undefined ? {} : { fetch: fetchImpl });
}
