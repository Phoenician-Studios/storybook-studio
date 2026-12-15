import { readEmailConfig, type EmailSettings } from "./config";
import { createPlunkSender, type PlunkOptions } from "./plunk";
import type { EmailTransport } from "./types";

export { readEmailConfig, type EmailConfig, type EmailSettings } from "./config";
export { EmailConfigError, EmailSendError } from "./errors";
export { createPlunkSender, plunkApiBase, plunkRequestBody, type PlunkOptions } from "./plunk";
export type { EmailMessage, EmailTransport, FetchLike } from "./types";

/**
 * The transport for these settings: Plunk when PLUNK_SECRET_KEY and
 * EMAIL_FROM are set, undefined when both are unset (email off). Throws
 * EmailConfigError when they're half set or invalid.
 */
export function emailTransportFor(settings: EmailSettings, options: PlunkOptions = {}): EmailTransport | undefined {
  const config = readEmailConfig(settings);
  return config === undefined ? undefined : createPlunkSender(config, options);
}
