"use server";

import { AccessDeniedError, BookOnOrderError, deleteBook, DeletionOnHoldError } from "@storybook-studio/db/access";
import { redirect } from "next/navigation";
import { z } from "zod";
import { currentParent } from "@/lib/auth";
import { getBindings } from "@/lib/bindings";
import { bookDeletePathFor } from "@/lib/grownUp/paths";
import { errorName, serverLog } from "@/lib/log";

// Deleting a book (SS-230). The actor is the verified parent session (null in
// kid mode), never the form; the data-access layer checks the policy (own
// family, grown-up PIN), legal holds and print orders, and writes the audit row.

const deleteForm = z.object({ bookId: z.string().min(1).max(64), confirmDelete: z.literal("yes") });

type Refusal = "confirm" | "pin" | "held" | "ordered" | "failed";

async function removeBook(parent: NonNullable<Awaited<ReturnType<typeof currentParent>>>, form: FormData): Promise<Refusal | null> {
  const parsed = deleteForm.safeParse({ bookId: form.get("bookId"), confirmDelete: form.get("confirmDelete") });
  if (!parsed.success) return "confirm";
  const { db, media } = await getBindings();
  try {
    const result = await deleteBook({ db, actor: parent }, media, parsed.data.bookId);
    // Counts only. Files R2 couldn't delete straight away are finished by the nightly retention job.
    serverLog.log(result.filesPending > 0 ? "warn" : "info", "book.deleted", { ...result });
    return null;
  } catch (error) {
    // A legal hold: the parent gets a generic message, never the reason.
    if (error instanceof DeletionOnHoldError) return "held";
    if (error instanceof BookOnOrderError) return "ordered";
    if (error instanceof AccessDeniedError) {
      serverLog.log("warn", "book.delete_refused", { error: errorName(error), reason: error.reason });
      return error.reason === "grown_up_pin_required" ? "pin" : "failed";
    }
    throw error;
  }
}

/** Delete one of the signed-in parent's books and everything in it. */
export async function deleteBookAction(form: FormData): Promise<void> {
  const parent = await currentParent();
  if (!parent) redirect("/sign-in");
  const refusal = await removeBook(parent, form);
  if (refusal === null) redirect("/family?bookDeleted=1");
  const page = bookDeletePathFor(String(form.get("bookId")));
  redirect(page === null ? "/family" : `${page}?error=${refusal}`);
}
