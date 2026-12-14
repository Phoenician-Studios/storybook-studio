import type { EmailSender } from "@storybook-studio/db/access";

// How account email leaves the app, per environment (SS-60).
//
// - local: a development outbox. Each message is written as a text file to
//   apps/web/.dev-outbox/ (gitignored) so you can open the verification link.
//   Nothing is sent and nothing is logged. Works under `npm run dev`.
// - dev, staging, production: no sender yet. Choosing the email provider
//   (product plan §7: Cloudflare Email Service or Postmark) and a sending
//   domain is an open decision. Until then sign-up fails closed with a 503,
//   so no account can exist that can't be verified.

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

/** The sender for this environment, or undefined where none is configured (auth then fails closed). */
export function emailSenderFor(appEnv: string): EmailSender | undefined {
  return appEnv === "local" ? devOutbox() : undefined;
}
