"use server";

import { AccessDeniedError, InvalidInputError, keepForPrivatePrint, KeepNotAllowedError, moderationFields } from "@storybook-studio/db/access";
import { redirect } from "next/navigation";
import { z } from "zod";
import { currentParent } from "@/lib/auth";
import { getBindings } from "@/lib/bindings";
import { bookPreviewPathFor, withQueryParam } from "@/lib/grownUp/paths";
import { errorName, serverLog } from "@/lib/log";

// The "Keep it" action on a personal-info notice in the print checks
// (SS-173). The actor comes from the verified session (currentParent), never
// from the form. The form names the notice (book, field, page) and the field
// revision the parent looked at; the data-access function checks the policy
// (own family, grown-up PIN), the parent rule in reviewRules.ts and the
// revision, and writes the audit row. Nothing here logs the book's words.

const opaqueId = z.string().min(1).max(64);
const keepForm = z.strictObject({
  bookId: opaqueId,
  field: z.enum(moderationFields),
  pageId: z.union([opaqueId, z.literal("")]),
  revision: z.coerce.number().int().nonnegative(),
});

const field = (formData: FormData, name: string) => {
  const value = formData.get(name);
  return typeof value === "string" ? value : undefined;
};

export type KeepActionOutcome = "kept" | "pin" | "changed" | "staff" | "not_allowed" | "failed" | "signed_out" | "not_found";

async function keep(bookId: string, formData: FormData): Promise<KeepActionOutcome> {
  const parent = await currentParent();
  if (!parent) return "signed_out";
  const form = keepForm.safeParse({ bookId, field: field(formData, "field"), pageId: field(formData, "pageId"), revision: field(formData, "revision") });
  if (!form.success) return "failed";
  const { db } = await getBindings();
  try {
    const { pageId, ...rest } = form.data;
    await keepForPrivatePrint({ db, actor: parent }, { ...rest, pageId: pageId === "" ? null : pageId });
    serverLog.log("info", "preview.kept_for_private_print", { field: form.data.field });
    return "kept";
  } catch (error) {
    if (error instanceof KeepNotAllowedError) {
      serverLog.log("info", "preview.keep_refused", { reason: error.reason });
      if (error.reason === "content_changed") return "changed";
      if (error.reason === "staff_review" || error.reason === "review_hold") return "staff";
      return "not_allowed";
    }
    if (error instanceof InvalidInputError) return "failed";
    if (error instanceof AccessDeniedError) {
      serverLog.log("warn", "preview.keep_denied", { error: errorName(error), reason: error.reason });
      if (error.reason === "grown_up_pin_required") return "pin";
      return "not_found";
    }
    serverLog.log("error", "preview.keep_failed", { error: errorName(error) });
    return "failed";
  }
}

/** Keep one personal-info notice for a private print, then go back to the book's print checks. */
export async function keepForPrivatePrintAction(formData: FormData): Promise<void> {
  const bookId = field(formData, "bookId") ?? "";
  // Back to the format (SS-95) and the "Original art" choice (SS-131) being checked, if the form names valid ones.
  const back = bookPreviewPathFor(bookId, field(formData, "trim"), field(formData, "art"));
  if (back === null) redirect("/family");
  const outcome = await keep(bookId, formData);
  if (outcome === "signed_out") redirect("/sign-in");
  if (outcome === "not_found") redirect("/family");
  redirect(outcome === "kept" ? withQueryParam(back, "kept", "1") : withQueryParam(back, "keepError", outcome));
}
