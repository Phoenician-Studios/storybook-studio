import { waitlistPeriods } from "@storybook-studio/policy";
import type { OutgoingEmail } from "../auth/email";

// The waitlist emails (SS-45). To the grown-up's own address only. Fixed
// copy: the links and nothing else, never a name and never anything about a
// child. Every waitlist email carries the link to leave the list. The copy is
// a draft, pending legal review.

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
}

/** The double opt-in email: the address joins the list only when the link is opened. */
export function waitlistConfirmationEmail(to: string, confirmUrl: string, leaveUrl: string): OutgoingEmail {
  const subject = "Confirm your email for the Storybook Studio waitlist";
  const expiry = `The link works once and expires in ${waitlistPeriods.confirmLinkHours} hours. You aren’t on the waitlist until you open it.`;
  const purpose = "Once you’re on the list, we’ll only email you news about our launch.";
  const ignore = `If you didn’t ask for this, you can ignore this email: we delete the address after ${waitlistPeriods.unconfirmedDays} days.`;
  const text = [
    "Thank you for your interest in Storybook Studio.",
    "",
    "Confirm your email address to join the waitlist:",
    confirmUrl,
    "",
    expiry,
    purpose,
    "",
    ignore,
    "To remove your address now, or to leave the waitlist later:",
    leaveUrl,
  ].join("\n");
  const html = `<p>Thank you for your interest in Storybook Studio.</p>
<p>Confirm your email address to join the waitlist:</p>
<p><a href="${escapeHtml(confirmUrl)}">Confirm my email</a></p>
<p>${expiry} ${purpose}</p>
<p>${ignore} To remove your address now, or to leave the waitlist later: <a href="${escapeHtml(leaveUrl)}">leave the waitlist</a>.</p>`;
  return { to, subject, text, html };
}

/**
 * Sent when a confirmed address is entered on the form again. The form
 * itself answers the same way for every address, so only the owner of the
 * inbox learns it is already on the list; the email also gives them a fresh
 * link to leave.
 */
export function waitlistAlreadyJoinedEmail(to: string, leaveUrl: string): OutgoingEmail {
  const subject = "You’re already on the Storybook Studio waitlist";
  const text = [
    "This email address was entered on the Storybook Studio waitlist again.",
    "It’s already on the list, so there’s nothing more to do. We’ll email you news about our launch.",
    "",
    "To leave the waitlist:",
    leaveUrl,
  ].join("\n");
  const html = `<p>This email address was entered on the Storybook Studio waitlist again.</p>
<p>It’s already on the list, so there’s nothing more to do. We’ll email you news about our launch.</p>
<p>To leave the waitlist: <a href="${escapeHtml(leaveUrl)}">leave the waitlist</a>.</p>`;
  return { to, subject, text, html };
}
