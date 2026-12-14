"use server";

import { AccessDeniedError, DeletionOnHoldError, deleteChildProfile } from "@storybook-studio/db/access";
import { redirect } from "next/navigation";
import { z } from "zod";
import { currentParent } from "@/lib/auth";
import { getBindings } from "@/lib/bindings";
import { errorName, serverLog } from "@/lib/log";

// Server actions for the privacy dashboard (SS-66). The actor comes from the
// verified session (currentParent), never from the form. The data-access
// function checks the policy layer (own family, grown-up PIN) and writes the
// audit row; this only reads the child's ID and the confirmation.

const deleteForm = z.object({
  childProfileId: z.string().min(1).max(64),
  confirmDelete: z.literal("yes"),
});

type DeleteOutcome = "deleted" | "confirm" | "pin" | "held" | "failed" | "signed_out";

async function deleteChild(formData: FormData): Promise<DeleteOutcome> {
  const parent = await currentParent();
  if (!parent) return "signed_out";
  const form = deleteForm.safeParse({ childProfileId: formData.get("childProfileId"), confirmDelete: formData.get("confirmDelete") });
  if (!form.success) return "confirm";

  const { db, media } = await getBindings();
  try {
    const result = await deleteChildProfile({ db, actor: parent }, media, form.data.childProfileId);
    // Counts only. Files R2 couldn't delete straight away are finished by the nightly retention job.
    serverLog.log(result.filesPending > 0 ? "warn" : "info", "privacy.child_deleted", {
      pages: result.pages,
      books: result.books,
      files: result.files,
      filesPending: result.filesPending,
    });
    return "deleted";
  } catch (error) {
    // A legal hold (SS-66): the parent gets a generic message, never the reason.
    if (error instanceof DeletionOnHoldError) {
      serverLog.log("warn", "privacy.delete_held", {});
      return "held";
    }
    if (error instanceof AccessDeniedError) {
      serverLog.log("warn", "privacy.delete_refused", { error: errorName(error), reason: error.reason });
      return error.reason === "grown_up_pin_required" ? "pin" : "failed";
    }
    throw error;
  }
}

/** Delete one of the signed-in parent's children and everything linked to them. */
export async function deleteChildProfileAction(formData: FormData): Promise<void> {
  const outcome = await deleteChild(formData);
  if (outcome === "signed_out") redirect("/sign-in");
  if (outcome === "deleted") redirect("/settings/privacy?deleted=1");
  redirect(`/settings/privacy?error=${outcome}`);
}
