"use server";

import { AccessDeniedError, ageBands, aiLevels, childAvatars, createChildProfile, InvalidInputError } from "@storybook-studio/db/access";
import { redirect } from "next/navigation";
import { z } from "zod";
import { currentParent } from "@/lib/auth";
import { getBindings } from "@/lib/bindings";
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
  aiLevel: z.enum(aiLevels),
});

const fields = ["nickname", "ageBand", "avatar", "pin", "pinConfirm", "aiLevel"] as const;

type Outcome = "created" | "invalid" | "pin_mismatch" | "vpc" | "failed" | "signed_out";

async function create(formData: FormData): Promise<Outcome> {
  const parent = await currentParent();
  if (!parent) return "signed_out";

  // Read only the known fields; anything else in the form (a family ID, an email) is ignored.
  const form = childForm.safeParse(Object.fromEntries(fields.map((name) => [name, formData.get(name) ?? undefined])));
  if (!form.success) return "invalid";
  if (form.data.pin !== form.data.pinConfirm) return "pin_mismatch";

  const { db } = await getBindings();
  try {
    await createChildProfile({ db, actor: parent }, parent.familyId, {
      nickname: form.data.nickname,
      ageBand: form.data.ageBand,
      avatar: form.data.avatar,
      pin: form.data.pin,
      aiLevel: form.data.aiLevel,
    });
    return "created";
  } catch (error) {
    if (error instanceof AccessDeniedError) {
      serverLog.log("warn", "child_profile.create_refused", { error: errorName(error), reason: error.reason });
      return error.reason === "consent_required" ? "vpc" : "failed";
    }
    if (error instanceof InvalidInputError) return "invalid";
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
