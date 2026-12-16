"use server";

import { AccessDeniedError, createSuggestion, decideSuggestion, InvalidInputError, suggestionStickers } from "@storybook-studio/db/access";
import type { Actor } from "@storybook-studio/policy";
import { redirect } from "next/navigation";
import { z } from "zod";
import { currentChild, currentParent } from "@/lib/auth";
import { getBindings } from "@/lib/bindings";
import { errorName, serverLog } from "@/lib/log";

// Suggestions on a page (SS-90): a grown-up leaves new words or a note; the
// child whose page it is (or the family's parent) takes or dismisses it. The
// actor is the verified session (the kid-mode child first, else the parent),
// never the form; the data-access layer authorizes and screens the text.
// Leaving one goes back to the page with an outcome in the URL; deciding
// answers the client, which updates the editor and the URL in place.

const opaqueId = z.string().min(1).max(64);
const pageRef = { bookId: opaqueId, number: z.coerce.number().int().min(1).max(64) };

const createInput = z.discriminatedUnion("kind", [
  z.object({ ...pageRef, pageId: opaqueId, kind: z.literal("words"), text: z.string().max(2000) }),
  z.object({ ...pageRef, pageId: opaqueId, kind: z.literal("note"), text: z.string().max(2000), sticker: z.enum(suggestionStickers).optional() }),
]);
const decideInput = z.object({ suggestionId: opaqueId, decision: z.enum(["take", "dismiss"]) }).strict();

async function sessionActor(): Promise<Actor | null> {
  return (await currentChild()) ?? (await currentParent());
}

function back(bookId: string, number: number, query: string): never {
  redirect(`/books/${encodeURIComponent(bookId)}/pages/${number}?${query}`);
}

function fieldsOf(form: FormData): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, value] of form.entries()) if (typeof value === "string" && value !== "") out[key] = value;
  return out;
}

function refused(event: string, error: unknown): void {
  if (error instanceof AccessDeniedError || error instanceof InvalidInputError) {
    serverLog.log("warn", event, { error: errorName(error) });
    return;
  }
  throw error;
}

/** Leave a suggestion. `suggestion=sent`, `not_sent` (the filter refused it; never why) or `failed`. */
export async function createSuggestionAction(form: FormData): Promise<void> {
  const parsed = createInput.safeParse(fieldsOf(form));
  if (!parsed.success) redirect("/kids");
  const { bookId, number, pageId, ...input } = parsed.data;
  const actor = await sessionActor();
  if (!actor) redirect("/kids");
  const { db } = await getBindings();
  let outcome = "failed";
  try {
    const { stored } = await createSuggestion({ db, actor }, pageId, input);
    outcome = stored ? "sent" : "not_sent";
  } catch (error) {
    refused("suggestion.create_refused", error);
  }
  back(bookId, number, `suggestion=${outcome}`);
}

export type DecideSuggestionResult =
  | { readonly ok: true; readonly text: string | null }
  | { readonly ok: false; readonly reason: "signed_out" | "failed" };

/**
 * Take or dismiss a suggestion. Answers with the words now on the page when
 * new words were taken, so the editor swaps them in where it stands (no
 * reload, so nothing it's still saving, a drawing included, is lost).
 */
export async function decideSuggestionAction(input: unknown): Promise<DecideSuggestionResult> {
  const parsed = decideInput.safeParse(input);
  if (!parsed.success) return { ok: false, reason: "failed" };
  const actor = await sessionActor();
  if (!actor) return { ok: false, reason: "signed_out" };
  const { db } = await getBindings();
  try {
    const { text } = await decideSuggestion({ db, actor }, parsed.data.suggestionId, parsed.data.decision);
    return { ok: true, text };
  } catch (error) {
    refused("suggestion.decide_refused", error);
    return { ok: false, reason: "failed" };
  }
}
