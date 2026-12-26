"use server";

import {
  AccessDeniedError,
  ConsentVerificationError,
  InvalidInputError,
  recordParentalConsent,
  revokeParentalConsent,
  setSeparateConsent,
} from "@storybook-studio/db/access";
import { isSeparateConsentPurpose } from "@storybook-studio/policy";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";
import { currentParent } from "@/lib/auth";
import { getBindings } from "@/lib/bindings";
import { errorName, serverLog } from "@/lib/log";
import { directNotice } from "./notice";
import { toggleReturnPaths, type ToggleChange, type ToggleOutcome, type ToggleReturnPath } from "./toggleOutcomes";
import { vpcVerifierFor } from "./verifiers";

// Server actions for verifiable parental consent (SS-61). The actor comes
// from the verified session (currentParent), never from the form; the family
// is the parent's own. The data-access functions check the policy layer and
// write the consent and audit rows.

const grantForm = z.object({
  noticeVersion: z.string().min(1).max(64),
  confirmParent: z.literal("yes"),
});

const revokeForm = z.object({ confirmRevoke: z.literal("yes") });

// One toggle from the integral/separate-consent table (SS-62).
const toggleForm = z.object({
  purpose: z.string().refine(isSeparateConsentPurpose),
  value: z.enum(["on", "off"]),
});

/** The page to come back to, so a change returns to where it was made (SS-66). */
function toggleReturnPath(value: unknown): ToggleReturnPath {
  return toggleReturnPaths.find((path) => path === value) ?? "/settings/consent";
}

/** The verification fields (`vpc_*`) as plain strings, for the verifier to check. */
function verificationFields(formData: FormData): Record<string, string> {
  const fields: Record<string, string> = {};
  for (const [key, value] of formData) {
    if (key.startsWith("vpc_") && typeof value === "string") fields[key] = value;
  }
  return fields;
}

type GrantOutcome = "recorded" | "notice" | "unavailable" | "verify" | "pin" | "failed";

async function grant(formData: FormData): Promise<GrantOutcome | "signed_out"> {
  const parent = await currentParent();
  if (!parent) return "signed_out";

  const form = grantForm.safeParse({ noticeVersion: formData.get("noticeVersion"), confirmParent: formData.get("confirmParent") });
  // The parent must have been shown, and agreed to, the current notice.
  if (!form.success || form.data.noticeVersion !== directNotice.version) return "notice";

  const { db, appEnv } = await getBindings();
  const verifier = vpcVerifierFor(appEnv);
  if (!verifier) return "unavailable";

  try {
    await recordParentalConsent({ db, actor: parent }, parent.familyId, {
      verifier,
      submission: verificationFields(formData),
      noticeVersion: form.data.noticeVersion,
    });
    return "recorded";
  } catch (error) {
    if (error instanceof ConsentVerificationError) return "verify";
    if (error instanceof AccessDeniedError || error instanceof InvalidInputError) {
      serverLog.log("warn", "consent.grant_refused", { error: errorName(error) });
      // Changing consent needs the grown-up PIN (SS-65); the gate may have closed meanwhile.
      return error instanceof AccessDeniedError && error.reason === "grown_up_pin_required" ? "pin" : "failed";
    }
    throw error;
  }
}

/** Record VPC for the signed-in parent's family, after the notice and the verification check. */
export async function grantParentalConsent(formData: FormData): Promise<void> {
  const outcome = await grant(formData);
  // redirect() throws, so it stays outside the try above.
  if (outcome === "signed_out") redirect("/sign-in");
  if (outcome === "recorded") redirect("/family?consent=recorded");
  redirect(`/consent?error=${outcome}`);
}

async function revoke(formData: FormData): Promise<"revoked" | "confirm" | "pin" | "failed" | "signed_out"> {
  const parent = await currentParent();
  if (!parent) return "signed_out";
  if (!revokeForm.safeParse({ confirmRevoke: formData.get("confirmRevoke") }).success) return "confirm";

  const { db } = await getBindings();
  try {
    await revokeParentalConsent({ db, actor: parent }, parent.familyId);
    return "revoked";
  } catch (error) {
    if (error instanceof AccessDeniedError) {
      serverLog.log("warn", "consent.revoke_refused", { error: errorName(error), reason: error.reason });
      return error.reason === "grown_up_pin_required" ? "pin" : "failed";
    }
    throw error;
  }
}

/** Withdraw VPC (and every separate consent with it) for the signed-in parent's family. */
export async function revokeParentalConsentAction(formData: FormData): Promise<void> {
  const outcome = await revoke(formData);
  if (outcome === "signed_out") redirect("/sign-in");
  if (outcome === "revoked") redirect("/settings/consent?revoked=1");
  redirect(`/settings/consent?error=${outcome}`);
}

async function toggle(input: unknown): Promise<ToggleOutcome> {
  const parent = await currentParent();
  if (!parent) return "signed_out";
  const form = toggleForm.safeParse(input);
  if (!form.success) return "invalid";

  const { db } = await getBindings();
  try {
    await setSeparateConsent({ db, actor: parent }, parent.familyId, {
      purpose: form.data.purpose,
      granted: form.data.value === "on",
      // The notice the parent is shown with the toggles on this page.
      noticeVersion: directNotice.version,
    });
    return "saved";
  } catch (error) {
    if (error instanceof AccessDeniedError) {
      serverLog.log("warn", "consent.toggle_refused", { error: errorName(error), reason: error.reason });
      if (error.reason === "grown_up_pin_required") return "pin";
      return error.reason === "consent_required" ? "vpc" : "failed";
    }
    if (error instanceof InvalidInputError) return "invalid";
    throw error;
  }
}

/**
 * Turn one separate-consent toggle on or off for the signed-in parent's
 * family (SS-62), then come back to the page. The form's own action, for a
 * page without JavaScript. The family comes from the session, never the form.
 */
export async function setSeparateConsentAction(formData: FormData): Promise<void> {
  const outcome = await toggle({ purpose: formData.get("purpose"), value: formData.get("value") });
  const back = toggleReturnPath(formData.get("returnTo"));
  if (outcome === "signed_out") redirect("/sign-in");
  if (outcome === "saved") redirect(`${back}?saved=1#privacy`);
  redirect(`${back}?toggleError=${outcome}#privacy`);
}

/**
 * The same change without leaving the page (SS-242): the switch has already
 * moved, so this says how the save ended. The page is rendered again with the
 * answer, also after a refusal, so the switches end up showing what is saved.
 */
export async function saveSeparateConsentAction(change: ToggleChange): Promise<ToggleOutcome> {
  // The argument comes from the browser, whatever its type says.
  const input: Partial<Record<keyof ToggleChange, unknown>> = Object(change);
  const outcome = await toggle(input);
  if (outcome !== "signed_out") revalidatePath(toggleReturnPath(input.returnTo));
  return outcome;
}
