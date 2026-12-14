import type { EmailSender } from "@storybook-studio/db/access";
import type { Env } from "./runtime";

// How the jobs Worker sends email to parents (SS-66: the withdrawal
// reminders), through the same `EmailSender` abstraction the web app's
// account email uses (apps/web/lib/email.ts).
//
// No environment has a sender yet: the email provider and sending domain
// are an open decision (product plan §7: Cloudflare Email Service or
// Postmark), and the web app's local outbox writes files, which a Worker
// can't. Until one is chosen, the reminder rule fails safe: it sends
// nothing, logs `retention.reminder.skipped`, and the deletion still runs on
// time. Plug the provider in here when it's chosen.

/**
 * How a job sends one email to a parent (SS-115): the warnings before a
 * retention deletion and the withdrawal reminders. Structurally the same as
 * the web app's `EmailSender`, so one provider adapter serves both. The
 * retention warnings wait in a durable outbox (`retention_warning.emailed_at`)
 * until a mailer exists, and are shown on the parent dashboard meanwhile.
 */
export type Mailer = EmailSender;

/** The mailer for this environment, or undefined where none is configured (today: everywhere). */
export function mailerFor(env: Env): Mailer | undefined {
  return emailSenderFor(env);
}

/** The sender for this environment, or undefined where none is configured. */
export function emailSenderFor(env: Env): EmailSender | undefined {
  void env;
  return undefined;
}
