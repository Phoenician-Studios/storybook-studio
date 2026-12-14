"use server";

import { AccessDeniedError, DeletionOnHoldError, deleteChildProfile, deleteFamilyAccount, InvalidInputError } from "@storybook-studio/db/access";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { z } from "zod";
import { currentParent, getParentAuth } from "@/lib/auth";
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

// Deleting the whole account (SS-165). The form carries only the account
// password and the confirmation tick; the session cookie says who and which
// family. The data-access layer checks the session (not kid mode), the policy
// (own family, grown-up PIN) and the password (rate-limited), and records the
// request. Nothing here logs the password.

const deleteAccountForm = z.strictObject({
  password: z.string().min(1).max(128),
  confirmDeleteAccount: z.literal("yes"),
});

type DeleteAccountOutcome = "deleted" | "confirm" | "pin" | "wrong_password" | "rate_limited" | "held" | "failed" | "signed_out";

const formField = (formData: FormData, name: string) => {
  const value = formData.get(name);
  return typeof value === "string" ? value : undefined;
};

async function deleteAccount(formData: FormData): Promise<DeleteAccountOutcome> {
  const form = deleteAccountForm.safeParse({ password: formField(formData, "password"), confirmDeleteAccount: formField(formData, "confirmDeleteAccount") });
  if (!form.success) return "confirm";
  const requestHeaders = await headers();
  try {
    const { auth, db } = await getParentAuth();
    const { media } = await getBindings();
    const result = await deleteFamilyAccount(auth, db, media, requestHeaders, { password: form.data.password });
    switch (result.status) {
      case "deleted":
        // Counts only. Files R2 couldn't delete straight away are finished by the nightly retention job.
        serverLog.log(result.filesPending > 0 ? "warn" : "info", "privacy.account_deleted", {
          children: result.children,
          books: result.books,
          files: result.files,
          filesPending: result.filesPending,
        });
        return "deleted";
      case "held":
        // A legal hold: the request is recorded and runs when the hold ends. The parent gets a generic message, never the reason.
        serverLog.log("warn", "privacy.account_delete_held", {});
        return "held";
      default:
        return result.status;
    }
  } catch (error) {
    if (error instanceof InvalidInputError) return "confirm";
    if (error instanceof AccessDeniedError) {
      serverLog.log("warn", "privacy.account_delete_refused", { error: errorName(error), reason: error.reason });
      if (error.reason === "not_found") return "signed_out";
      return error.reason === "grown_up_pin_required" ? "pin" : "failed";
    }
    serverLog.log("error", "privacy.account_delete_failed", { error: errorName(error) });
    return "failed";
  }
}

/**
 * Delete the signed-in parent's whole family account, behind the grown-up
 * PIN and the account password. On success the parent is signed out (their
 * sessions are deleted) and lands on a page that says what happened.
 */
export async function deleteAccountAction(formData: FormData): Promise<void> {
  const outcome = await deleteAccount(formData);
  if (outcome === "deleted") redirect("/account-deleted");
  if (outcome === "signed_out") redirect("/sign-in");
  redirect(`/settings/privacy?accountError=${outcome}#delete-account`);
}
