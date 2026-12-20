"use server";

import { InvalidInputError, joinWaitlist, leaveWaitlist, WaitlistBusyError, waitlistEmail } from "@storybook-studio/db/access";
import { redirect } from "next/navigation";
import { z } from "zod";
import { errorName, serverLog } from "@/lib/log";
import { recordMarketing } from "@/lib/marketing/metrics";
import { verifyTurnstile } from "@/lib/security/turnstile";
import { openWaitlist, waitlistDatabase } from "./server";

// Server actions for the parent-only waitlist (SS-45). Public: the visitor
// has no account, so there is no actor. What the form may send is closed
// (`joinForm`): a grown-up's email address, the adult box and the Turnstile
// token. Nothing about a child, and anything else in the request is refused.
//
// The answer never says whether an address is already on the list: a new
// address, an unconfirmed one, a confirmed one and one past its email limit
// all get "sent". Logs carry outcomes only, never an address or a token. A
// new confirmation email is counted (SS-48, `waitlist.joined`: no address, no
// ID), so the pricing test can compare sign-ups per variant.

const joinForm = z.strictObject({
  email: z.string().max(320),
  adultAttested: z.boolean(),
  turnstileToken: z.string().max(2048),
});

export type JoinWaitlistState =
  /** Accepted. If the address can get an email, one is on its way. */
  | { readonly status: "sent" }
  /** The form's own checks failed again on the server. */
  | { readonly status: "invalid"; readonly fields: readonly ("email" | "adultAttested")[] }
  /** The security check didn't pass. */
  | { readonly status: "security_check" }
  /** Too many sign-ups right now, or the email couldn't be sent. Try again later. */
  | { readonly status: "try_later" }
  /** The waitlist is closed here. */
  | { readonly status: "closed" };

export async function joinWaitlistAction(input: unknown): Promise<JoinWaitlistState> {
  const waitlist = await openWaitlist();
  if (!waitlist) return { status: "closed" };

  const form = joinForm.safeParse(input);
  if (!form.success) return { status: "invalid", fields: ["email", "adultAttested"] };
  const fields: ("email" | "adultAttested")[] = [];
  if (!waitlistEmail.safeParse(form.data.email).success) fields.push("email");
  if (!form.data.adultAttested) fields.push("adultAttested");
  if (fields.length > 0) return { status: "invalid", fields };

  const { config, db } = waitlist;
  const check = await verifyTurnstile({
    secretKey: config.turnstileSecretKey,
    token: form.data.turnstileToken,
    allowedHostnames: config.turnstileAllowedHostnames,
    action: "waitlist",
  });
  if (check !== "verified") {
    if (check === "unavailable") serverLog.log("error", "waitlist.turnstile_unavailable", { alert: true });
    return { status: "security_check" };
  }

  try {
    const outcome = await joinWaitlist(db, config.email, { email: form.data.email, adultAttested: form.data.adultAttested, baseURL: config.baseURL });
    serverLog.log("info", "waitlist.join", { outcome });
    // SS-46 sets the variant once the pricing test assigns one.
    if (outcome === "confirmation_sent") await recordMarketing({ name: "waitlist.joined", variant: "none" });
    return { status: "sent" };
  } catch (error) {
    if (error instanceof InvalidInputError) return { status: "invalid", fields: [error.field === "email" ? "email" : "adultAttested"] };
    if (error instanceof WaitlistBusyError) {
      serverLog.log("error", "waitlist.busy", { alert: true });
      return { status: "try_later" };
    }
    serverLog.log("error", "waitlist.join_failed", { error: errorName(error), alert: true });
    return { status: "try_later" };
  }
}

/**
 * "Leave the waitlist" on /waitlist/leave: deletes the address the link's
 * token names. A link that no longer names an address (used, replaced by a
 * newer email, or made up) gets "this link no longer works", never "you've
 * left": someone holding an old link may still be on the list.
 */
export async function leaveWaitlistAction(formData: FormData): Promise<void> {
  const token = formData.get("token");
  let outcome: "left" | "invalid" | "failed";
  try {
    outcome = await leaveWaitlist(await waitlistDatabase(), typeof token === "string" ? token : null);
  } catch (error) {
    serverLog.log("error", "waitlist.leave_failed", { error: errorName(error), alert: true });
    outcome = "failed";
  }
  if (outcome !== "failed") serverLog.log("info", "waitlist.leave", { outcome });
  redirect(outcome === "left" ? "/waitlist/leave?done=1" : outcome === "invalid" ? "/waitlist/leave?invalid=1" : "/waitlist/leave?failed=1");
}
