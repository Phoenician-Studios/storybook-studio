"use server";

import {
  AccessDeniedError,
  ageBands,
  aiLevels,
  childAvatars,
  createChildProfile,
  defaultAiLevelFor,
  InvalidInputError,
  setChildAiLevel,
} from "@storybook-studio/db/access";
import { redirect } from "next/navigation";
import { z } from "zod";
import { currentParent } from "@/lib/auth";
import { getBindings } from "@/lib/bindings";
import { childDetailsPathFor } from "@/lib/grownUp/paths";
import { errorName, serverLog } from "@/lib/log";

// Server action for adding a child profile (SS-63). The actor and the family
// come from the verified session (currentParent), never from the form. The
// form carries only the minimal fields: nickname, age band, a preset avatar,
// a 4-digit PIN and the AI level. The data-access layer checks the policy
// (VPC first) and hashes the PIN; nothing here logs the form's values.

const childForm = z.strictObject({
  nickname: z.string().trim().min(1).max(30),
  ageBand: z.enum(ageBands),
  avatar: z.enum(childAvatars),
  pin: z.string().regex(/^[0-9]{4}$/),
  pinConfirm: z.string(),
  // The parent's explicit pick. Left out, the age mode's default applies (defaultAiLevelByMode: Off, SS-174).
  aiLevel: z.enum(aiLevels).optional(),
});

const fields = ["nickname", "ageBand", "avatar", "pin", "pinConfirm", "aiLevel"] as const;

type Outcome = "created" | "invalid" | "pin_mismatch" | "pin_conflict" | "pin" | "vpc" | "failed" | "signed_out";

async function create(formData: FormData): Promise<Outcome> {
  const parent = await currentParent();
  if (!parent) return "signed_out";

  // Read only the known fields; anything else in the form (a family ID, an email) is ignored.
  const form = childForm.safeParse(Object.fromEntries(fields.map((name) => [name, formData.get(name) ?? undefined])));
  if (!form.success) return "invalid";
  if (form.data.pin !== form.data.pinConfirm) return "pin_mismatch";
  // No pick: the server's default for the child's age mode (Off, SS-174), never one from the form.
  const aiLevel = form.data.aiLevel ?? defaultAiLevelFor(form.data.ageBand);
  if (aiLevel === null) return "invalid";

  const { db } = await getBindings();
  try {
    await createChildProfile({ db, actor: parent }, parent.familyId, {
      nickname: form.data.nickname,
      ageBand: form.data.ageBand,
      avatar: form.data.avatar,
      pin: form.data.pin,
      aiLevel,
    });
    return "created";
  } catch (error) {
    if (error instanceof AccessDeniedError) {
      serverLog.log("warn", "child_profile.create_refused", { error: errorName(error), reason: error.reason });
      // Adding a child needs the grown-up PIN (SS-65); the gate may have closed meanwhile.
      if (error.reason === "grown_up_pin_required") return "pin";
      return error.reason === "consent_required" ? "vpc" : "failed";
    }
    // A child's PIN can't be the grown-up PIN (SS-65).
    if (error instanceof InvalidInputError) return error.field === "pinMatchesGrownUpPin" ? "pin_conflict" : "invalid";
    throw error;
  }
}

/** Add a child profile to the signed-in parent's family. */
export async function createChildProfileAction(formData: FormData): Promise<void> {
  const outcome = await create(formData);
  // redirect() throws, so it stays outside the try above.
  if (outcome === "signed_out") redirect("/sign-in");
  if (outcome === "created") redirect("/family/children?added=1");
  redirect(`/family/children?error=${outcome}#add`);
}

// Changing a child's AI level (SS-65): the child's ID and the new level only.
// The data-access layer checks the policy, which needs the grown-up PIN.
const aiLevelForm = z.strictObject({ childProfileId: z.string().min(1).max(64), aiLevel: z.enum(aiLevels) });

type AiLevelOutcome = "saved" | "invalid" | "pin" | "failed" | "signed_out";

async function changeAiLevel(formData: FormData): Promise<AiLevelOutcome> {
  const parent = await currentParent();
  if (!parent) return "signed_out";
  const form = aiLevelForm.safeParse({
    childProfileId: formData.get("childProfileId") ?? undefined,
    aiLevel: formData.get("aiLevel") ?? undefined,
  });
  if (!form.success) return "invalid";
  const { db } = await getBindings();
  try {
    await setChildAiLevel({ db, actor: parent }, form.data.childProfileId, form.data.aiLevel);
    return "saved";
  } catch (error) {
    if (error instanceof AccessDeniedError) {
      serverLog.log("warn", "child_profile.ai_level_refused", { error: errorName(error), reason: error.reason });
      return error.reason === "grown_up_pin_required" ? "pin" : "failed";
    }
    if (error instanceof InvalidInputError) return "invalid";
    throw error;
  }
}

/** Change one of the signed-in parent's children's AI level, behind the grown-up PIN. */
export async function setChildAiLevelAction(formData: FormData): Promise<void> {
  const outcome = await changeAiLevel(formData);
  if (outcome === "signed_out") redirect("/sign-in");
  // Back to the child's page (SS-232), or the list for an ID that can't be one.
  const page = childDetailsPathFor(String(formData.get("childProfileId")));
  if (page === null) redirect("/family/children");
  redirect(outcome === "saved" ? `${page}?aiSaved=1#ai` : `${page}?aiError=${outcome}#ai`);
}
