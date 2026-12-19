import { parseWaitlistConfig, WaitlistNotConfiguredError, type Database, type WaitlistConfig } from "@storybook-studio/db/access";
import { getBindings } from "@/lib/bindings";
import { emailSenderFor } from "@/lib/email";
import { serverLog } from "@/lib/log";

// The waitlist for this request (SS-45). Server code only. Fails closed: the
// form is open only where WAITLIST_OPEN is "true" and Turnstile, the app URL
// and an email sender are all configured (docs/waitlist.md). Anything else is
// "closed": the page shows no form and the server action refuses, so no
// address is stored that could never be confirmed.

export interface OpenWaitlist {
  readonly config: WaitlistConfig;
  readonly db: Database;
  /** The Turnstile widget's public site key. */
  readonly siteKey: string;
}

/** The open waitlist, or null where it is switched off or not fully configured. */
export async function openWaitlist(): Promise<OpenWaitlist | null> {
  const bindings = await getBindings();
  // Switched off on purpose (production, until the copy's legal review): quiet, and no sender is built.
  if (bindings.waitlistSettings.WAITLIST_OPEN !== "true") return null;
  try {
    const config = parseWaitlistConfig(bindings.waitlistSettings, emailSenderFor(bindings.emailSettings));
    if (!bindings.turnstileSiteKey) throw new WaitlistNotConfiguredError(["TURNSTILE_SITE_KEY"]);
    return { config, db: bindings.db, siteKey: bindings.turnstileSiteKey };
  } catch (error) {
    if (!(error instanceof WaitlistNotConfiguredError)) throw error;
    // Switched on but missing a setting: someone has to finish the set-up. Names only, never values.
    serverLog.log("warn", "waitlist.not_configured", { settings: error.missing.join(",") });
    return null;
  }
}

/** The database for the confirm and leave links. They work whether or not the form is open: a link we sent must keep working. */
export async function waitlistDatabase(): Promise<Database> {
  return (await getBindings()).db;
}
