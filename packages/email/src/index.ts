import { readEmailConfig, type EmailSettings } from "./config";
import { createPlunkContacts, type EmailContactDeleter, type PlunkContactsOptions } from "./contacts";
import { createPlunkSender, type PlunkOptions } from "./plunk";
import type { EmailTransport } from "./types";

export { readEmailConfig, type EmailConfig, type EmailSettings } from "./config";
export { createPlunkContacts, type ContactDeletion, type EmailContactDeleter, type PlunkContactsOptions } from "./contacts";
export { EmailConfigError, EmailContactError, EmailSendError } from "./errors";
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

/**
 * The contact deleter for these settings (SS-180): Plunk when
 * PLUNK_SECRET_KEY and EMAIL_FROM are set, undefined when both are unset.
 * Throws EmailConfigError when they're half set or invalid, like the sender.
 */
export function emailContactsFor(settings: EmailSettings, options: PlunkContactsOptions = {}): EmailContactDeleter | undefined {
  const config = readEmailConfig(settings);
  return config === undefined ? undefined : createPlunkContacts(config, options);
}
