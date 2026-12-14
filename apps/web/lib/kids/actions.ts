"use server";

import { AccessDeniedError, endChildSession, InvalidInputError, signInChild, startKidMode } from "@storybook-studio/db/access";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { z } from "zod";
import { getParentAuth } from "@/lib/auth";
import { errorName, serverLog } from "@/lib/log";

// Server actions for kid mode (SS-64). Every one works from the parent
// session cookie on this request, never from an ID in the form: the form
// carries only which child is signing in and the 4 digits they tapped. The
// data-access layer checks the session, the policy (own family, VPC) and the
// rate limit, and hashes nothing it logs. Nothing here logs the PIN.

const signInForm = z.strictObject({
  childProfileId: z.string().min(1).max(64),
  pin: z.string().regex(/^[0-9]{4}$/),
});

/** Hand the device to a child: locks the parent area on this session and opens the picker. */
export async function startKidModeAction(): Promise<void> {
  const requestHeaders = await headers();
  let started = false;
  try {
    const { auth, db } = await getParentAuth();
    started = await startKidMode(auth, db, requestHeaders);
  } catch (error) {
    serverLog.log("warn", "kid_mode.start_failed", { error: errorName(error) });
  }
  redirect(started ? "/kids" : "/sign-in");
}

type Outcome = "signed_in" | "wrong_pin" | "rate_limited" | "invalid" | "no_session" | "failed";

async function signIn(formData: FormData, childProfileId: string | null): Promise<Outcome> {
  const form = signInForm.safeParse({ childProfileId: childProfileId ?? undefined, pin: formData.get("pin") ?? undefined });
  if (!form.success) return "invalid";
  const requestHeaders = await headers();
  try {
    const { auth, db } = await getParentAuth();
    return await signInChild(auth, db, requestHeaders, form.data.childProfileId, form.data.pin);
  } catch (error) {
    if (error instanceof InvalidInputError) return "invalid";
    if (error instanceof AccessDeniedError) {
      serverLog.log("warn", "kid_mode.sign_in_refused", { error: errorName(error), reason: error.reason });
      return error.reason === "not_found" ? "no_session" : "failed";
    }
    serverLog.log("error", "kid_mode.sign_in_failed", { error: errorName(error) });
    return "failed";
  }
}

/** A child signs in with the 4 pictures (or digits) they tapped. */
export async function signInChildAction(formData: FormData): Promise<void> {
  const raw = formData.get("childProfileId");
  const childProfileId = typeof raw === "string" ? raw : null;
  const outcome = await signIn(formData, childProfileId);
  if (outcome === "signed_in") redirect("/kids/home");
  if (outcome === "no_session") redirect("/kids");
  const back = childProfileId && childProfileId.length <= 64 ? `child=${encodeURIComponent(childProfileId)}&` : "";
  redirect(`/kids?${back}error=${outcome}`);
}

/** The child is done (or it's a sibling's turn): back to the picker. The parent area stays locked. */
export async function switchChildAction(): Promise<void> {
  const requestHeaders = await headers();
  try {
    const { auth, db } = await getParentAuth();
    await endChildSession(auth, db, requestHeaders);
  } catch (error) {
    serverLog.log("warn", "kid_mode.switch_failed", { error: errorName(error) });
  }
  redirect("/kids");
}
