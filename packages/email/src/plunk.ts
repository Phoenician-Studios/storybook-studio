import { z } from "zod";
import type { EmailConfig } from "./config";
import { EmailSendError } from "./errors";
import { logoHeight, logoPng, logoWidth } from "./logo.generated";
import type { EmailMessage, EmailTransport, FetchLike } from "./types";

// The Plunk adapter (SS-170): one email per call to `POST /v1/send`
// (https://docs.useplunk.com/api-reference/public-api/sendEmail), with the
// project's secret key as a bearer token. Plunk sends `body` as HTML and
// derives the plain-text part itself; it has no plain-text field.
//
// What goes to Plunk: the parent's address, the sender, the subject and the
// HTML body. Our emails carry no child content (no names, titles, drawings or
// story text; see packages/db retention/warnings.ts and auth/email.ts), and
// this adapter adds one fixed thing, our logo (SS-223): the same picture in
// every email, carried inside the message (an inline attachment), so opening
// an email loads nothing from any server and tells nobody it was opened. No
// `data` (Plunk would store it on the contact), no headers, no other
// attachments. `subscribed: false`, so the parent's contact is
// never on a marketing list. Open and click tracking is a project setting in
// Plunk, and must be Disabled (docs/email.md).
//
// One attempt per call, with a timeout. A failure throws EmailSendError and
// the caller retries later (the retention sweep: the next run; sign-up: the
// parent asks again). No Idempotency-Key: Plunk's docs don't say whether a
// failed request claims the key, and a refused retry would silently drop a
// warning. Never logs; the error carries a status and a code only.

export const plunkApiBase = "https://next-api.useplunk.com";
const senderName = "Storybook Studio";
const defaultTimeoutMs = 10_000;

const logoContentId = "logo";
/** The top of every email. Mail apps that hold back pictures show the name instead. */
const logoHtml = `<p><img src="cid:${logoContentId}" alt="Storybook Studio" width="${logoWidth}" height="${logoHeight}" style="display:block;border:0"></p>\n`;

const accepted = z.object({
  success: z.literal(true),
  data: z.object({
    emails: z.array(z.object({ status: z.enum(["queued", "scheduled", "throttled"]) })).min(1),
  }),
});
const failure = z.object({ error: z.object({ code: z.string().regex(/^[A-Z][A-Z0-9_]{0,63}$/) }) });

export interface PlunkOptions {
  readonly fetch?: FetchLike;
  readonly timeoutMs?: number;
}

async function readJson(response: Response): Promise<unknown> {
  try {
    return await response.json();
  } catch {
    return undefined;
  }
}

/** The request body for one message. Exported for tests. */
export function plunkRequestBody(message: EmailMessage, from: string): Record<string, unknown> {
  return {
    to: message.to,
    from: { name: senderName, email: from },
    subject: message.subject,
    body: logoHtml + message.html,
    subscribed: false,
    attachments: [{ filename: "storybook-studio.png", content: logoPng, contentType: "image/png", contentId: logoContentId, disposition: "inline" }],
  };
}

/** A transport that sends through Plunk with this environment's key and sender. */
export function createPlunkSender(config: EmailConfig, options: PlunkOptions = {}): EmailTransport {
  const doFetch: FetchLike = options.fetch ?? ((input, init) => fetch(input, init));
  const timeoutMs = options.timeoutMs ?? defaultTimeoutMs;
  return {
    provider: "plunk",
    async send(message) {
      let response: Response;
      try {
        response = await doFetch(`${plunkApiBase}/v1/send`, {
          method: "POST",
          headers: { Authorization: `Bearer ${config.secretKey}`, "Content-Type": "application/json" },
          body: JSON.stringify(plunkRequestBody(message, config.from)),
          signal: AbortSignal.timeout(timeoutMs),
        });
      } catch {
        throw new EmailSendError(0, "NETWORK_ERROR", true);
      }
      const json = await readJson(response);
      if (!response.ok) {
        const parsed = failure.safeParse(json);
        const retryable = response.status === 429 || response.status >= 500;
        throw new EmailSendError(response.status, parsed.success ? parsed.data.error.code : "HTTP_ERROR", retryable);
      }
      const ok = accepted.safeParse(json);
      if (!ok.success) throw new EmailSendError(response.status, "UNEXPECTED_RESPONSE", true);
      // We never ask for throttling, so a throttled send wasn't sent: treat it as a failure.
      if (ok.data.data.emails.some((e) => e.status === "throttled")) throw new EmailSendError(response.status, "THROTTLED", true);
    },
  };
}
