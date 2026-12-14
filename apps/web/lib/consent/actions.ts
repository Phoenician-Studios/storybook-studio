"use server";

import {
  AccessDeniedError,
  ConsentVerificationError,
  InvalidInputError,
  recordParentalConsent,
  revokeParentalConsent,
} from "@storybook-studio/db/access";
import { redirect } from "next/navigation";
import { z } from "zod";
import { currentParent } from "@/lib/auth";
import { getBindings } from "@/lib/bindings";
import { errorName, serverLog } from "@/lib/log";
import { directNotice } from "./notice";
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

/** The verification fields (`vpc_*`) as plain strings, for the verifier to check. */
function verificationFields(formData: FormData): Record<string, string> {
  const fields: Record<string, string> = {};
  for (const [key, value] of formData) {
    if (key.startsWith("vpc_") && typeof value === "string") fields[key] = value;
  }
  return fields;
}

type GrantOutcome = "recorded" | "notice" | "unavailable" | "verify" | "failed";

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
      return "failed";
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

async function revoke(formData: FormData): Promise<"revoked" | "confirm" | "failed" | "signed_out"> {
  const parent = await currentParent();
  if (!parent) return "signed_out";
  if (!revokeForm.safeParse({ confirmRevoke: formData.get("confirmRevoke") }).success) return "confirm";

  const { db } = await getBindings();
  try {
    await revokeParentalConsent({ db, actor: parent }, parent.familyId);
    return "revoked";
  } catch (error) {
    if (error instanceof AccessDeniedError) {
      serverLog.log("warn", "consent.revoke_refused", { error: errorName(error) });
      return "failed";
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
