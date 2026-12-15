import type { EmailSender } from "@storybook-studio/db/access";
import { emailTransportFor, type EmailSettings } from "@storybook-studio/email";
import { serverLog } from "./log";

// How account email leaves the app, per environment (SS-60, SS-170).
//
// - local: a development outbox. Each message is written as a text file to
//   apps/web/.dev-outbox/ (gitignored) so you can open the verification link.
//   Nothing is sent and nothing is logged. Works under `npm run dev`.
// - dev, staging, production: Plunk (packages/email), once the environment
//   has the PLUNK_SECRET_KEY and EMAIL_FROM secrets (docs/email.md). Until
//   then there is no sender and sign-up fails closed with a 503, so no
//   account can exist that can't be verified. Half set or invalid: also no
//   sender, and an error log that alerts.

const outboxDir = ".dev-outbox";

function devOutbox(): EmailSender {
  return {
    async send(message) {
      const { mkdir, writeFile } = await import("node:fs/promises");
      const { join } = await import("node:path");
      await mkdir(outboxDir, { recursive: true });
      const file = join(outboxDir, `${Date.now()}-${crypto.randomUUID()}.txt`);
      await writeFile(file, `To: ${message.to}\nSubject: ${message.subject}\n\n${message.text}\n`, "utf8");
    },
  };
}

/** The raw settings this module reads: APP_ENV (var), PLUNK_SECRET_KEY and EMAIL_FROM (secrets). Never log these. */
export interface EmailBindings extends EmailSettings {
  readonly APP_ENV?: unknown;
}

/** The sender for this environment, or undefined where none is configured (auth then fails closed). */
export function emailSenderFor(settings: EmailBindings): EmailSender | undefined {
  const appEnv = typeof settings.APP_ENV === "string" ? settings.APP_ENV : "local";
  if (appEnv === "local") return devOutbox();
  try {
    return emailTransportFor({ PLUNK_SECRET_KEY: settings.PLUNK_SECRET_KEY, EMAIL_FROM: settings.EMAIL_FROM });
  } catch (error) {
    serverLog.log("error", "email.not_configured", { error: error instanceof Error ? error.name : "unknown", alert: true });
    return undefined;
  }
}
