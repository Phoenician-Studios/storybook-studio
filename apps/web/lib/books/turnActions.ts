"use server";

import { AccessDeniedError, InvalidInputError, passTurn, turnTasks } from "@storybook-studio/db/access";
import type { Actor } from "@storybook-studio/policy";
import { redirect } from "next/navigation";
import { z } from "zod";
import { currentChild, currentParent } from "@/lib/auth";
import { getBindings } from "@/lib/bindings";
import { emailSenderFor } from "@/lib/email";
import { errorName, serverLog } from "@/lib/log";

// Passing the turn on a book (SS-89). The actor is the verified session (the
// kid-mode child first, else the parent), never the form; the data-access
// layer checks `book.passTurn` and who may be next, and emails grown-ups
// only. Goes back to the page the form was on, with the outcome in the URL.

const opaqueId = z.string().min(1).max(64);
const input = z
  .object({
    bookId: opaqueId,
    /** The page the form is on: where to come back to. */
    fromPage: z.coerce.number().int().min(1).max(64),
    next: z.string().regex(/^(child|parent):[^:]{1,64}$/),
    pageNumber: z.union([z.literal(""), z.coerce.number().int().min(1).max(64)]),
    task: z.enum(turnTasks),
  })
  .strict();

async function sessionActor(): Promise<Actor | null> {
  return (await currentChild()) ?? (await currentParent());
}

/** Pass the turn. `turn=passed`, `turn=cant` (the next person can't do that part there) or `turn=failed`. */
export async function passTurnAction(form: FormData): Promise<void> {
  // Only the expected fields: Next.js adds its own ($ACTION_…) to server-action forms.
  const field = (name: string) => form.get(name) ?? undefined;
  const parsed = input.safeParse({
    bookId: field("bookId"),
    fromPage: field("fromPage"),
    next: field("next"),
    pageNumber: field("pageNumber"),
    task: field("task"),
  });
  if (!parsed.success) redirect("/kids");
  const { bookId, fromPage, next, pageNumber, task } = parsed.data;
  const actor = await sessionActor();
  if (!actor) redirect("/kids");
  const [kind, id] = next.split(":") as ["child" | "parent", string];
  const bindings = await getBindings();
  let outcome = "failed";
  try {
    const { alerts } = await passTurn(
      { db: bindings.db, actor },
      bookId,
      { next: kind === "child" ? { kind, childProfileId: id } : { kind, parentUserId: id }, pageNumber: pageNumber === "" ? null : pageNumber, task },
      { email: emailSenderFor(bindings.emailSettings) },
    );
    // Counts only: never who was emailed.
    if (alerts.failed > 0) serverLog.log("warn", "turn.alert_failed", { sent: alerts.sent, failed: alerts.failed });
    outcome = "passed";
  } catch (error) {
    if (!(error instanceof AccessDeniedError || error instanceof InvalidInputError)) throw error;
    if (error instanceof InvalidInputError && error.field === "task") outcome = "cant";
    serverLog.log("warn", "turn.pass_refused", { error: errorName(error) });
  }
  redirect(`/books/${encodeURIComponent(bookId)}/pages/${fromPage}?turn=${outcome}`);
}
