// Outgoing account email (SS-60): only the email-verification message today.
// The transport is injected. The app picks one per environment; this module
// never chooses a vendor, and never logs a message, an address or a link.

/** One outgoing email. `to` is the parent's own address. */
export interface OutgoingEmail {
  readonly to: string;
  readonly subject: string;
  readonly text: string;
  readonly html: string;
}

/** Sends account email. Throw if the message wasn't accepted. */
export interface EmailSender {
  /**
   * Set when the provider keeps a contact per recipient (SS-180: Plunk). The
   * senders in packages/db then record the address in `email_contact`
   * before each send (`trackedSender`), so the contact can be deleted later.
   */
  readonly provider?: "plunk";
  send(message: OutgoingEmail): Promise<void>;
}

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
}

/**
 * The verification email. Holds the one-time link and nothing about a child.
 * The parent's name is left out on purpose: the message only needs the link.
 */
export function verificationEmail(to: string, url: string): OutgoingEmail {
  const subject = "Confirm your email for Storybook Studio";
  const text = [
    "Welcome to Storybook Studio.",
    "",
    "Confirm your email address to finish setting up your parent account:",
    url,
    "",
    "The link works once and expires in 1 hour.",
    "If you didn't sign up, you can ignore this email and nothing more will happen.",
  ].join("\n");
  const safeUrl = escapeHtml(url);
  const html = `<p>Welcome to Storybook Studio.</p>
<p>Confirm your email address to finish setting up your parent account:</p>
<p><a href="${safeUrl}">Confirm my email</a></p>
<p>The link works once and expires in 1 hour. If you didn't sign up, you can ignore this email and nothing more will happen.</p>`;
  return { to, subject, text, html };
}
