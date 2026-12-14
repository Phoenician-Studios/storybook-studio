"use server";

import { AccessDeniedError, keepDraft } from "@storybook-studio/db/access";
import { redirect } from "next/navigation";
import { z } from "zod";
import { currentParent } from "@/lib/auth";
import { getBindings } from "@/lib/bindings";
import { errorName, serverLog } from "@/lib/log";

// "Keep this draft" on the family page (SS-115): a draft warned before its
// 12-month retention deletion counts as edited, and its warning is cleared.
// The actor comes from the verified session (currentParent), never from the
// form; the data-access layer checks the policy (`book.update`: the family's
// own book, with VPC). Not behind the grown-up PIN: keeping a draft deletes
// nothing and changes no consent.

const keepForm = z.object({ bookId: z.string().min(1).max(64) });

/** Keep one of the signed-in parent's warned drafts. */
export async function keepDraftAction(formData: FormData): Promise<void> {
  const parent = await currentParent();
  if (!parent) redirect("/sign-in");
  const form = keepForm.safeParse({ bookId: formData.get("bookId") });
  if (!form.success) redirect("/family?draft=failed");
  const { db } = await getBindings();
  try {
    await keepDraft({ db, actor: parent }, form.data.bookId);
  } catch (error) {
    if (error instanceof AccessDeniedError) {
      serverLog.log("warn", "retention.keep_draft_refused", { error: errorName(error), reason: error.reason });
      redirect("/family?draft=failed");
    }
    throw error;
  }
  serverLog.log("info", "retention.draft_kept", {});
  redirect("/family?draft=kept");
}
