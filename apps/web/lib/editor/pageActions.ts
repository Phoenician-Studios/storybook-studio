"use server";

import { layoutIds } from "@storybook-studio/book-layout";
import { AccessDeniedError, InvalidInputError, updatePageLayout, updatePageText } from "@storybook-studio/db/access";
import type { Actor } from "@storybook-studio/policy";
import { z } from "zod";
import { currentChild, currentParent } from "@/lib/auth";
import { getBindings } from "@/lib/bindings";
import { errorName, serverLog } from "@/lib/log";
import { maxPageTextLength } from "@/lib/voice/wav";

// Server actions for one page of a book (SS-70): save its words (exactly as
// written, scanned by the story-text filter, SS-106) and its layout. The
// actor is the verified session (the kid-mode child first, else the parent),
// never the request; the data-access layer checks `page.update`. Refusals
// come back as one generic outcome; only the error name is logged.

// `scribeFor` (SS-72, scribe mode): the child the family's parent is writing
// for on a co-authored book. The data-access layer checks it (`page.scribe`,
// the book's mode, the child's role, the page's credit); the first words then
// credit that child.
const textInput = z.object({ pageId: z.string().min(1).max(64), text: z.string().max(maxPageTextLength), scribeFor: z.string().min(1).max(64).optional() }).strict();
const layoutInput = z.object({ pageId: z.string().min(1).max(64), layout: z.enum(layoutIds) }).strict();

/**
 * `credit` (SS-72): a scribe-mode save refused because the page's words are
 * now credited to someone else (their first words landed first). Only the
 * fact, never whose.
 */
export type PageTextResult = { readonly ok: true; readonly personalInfo: boolean } | { readonly ok: false; readonly reason: "signed_out" | "failed" | "credit" };
export type PageLayoutResult = { readonly ok: true } | { readonly ok: false; readonly reason: "signed_out" | "failed" };

async function sessionActor(): Promise<Actor | null> {
  return (await currentChild()) ?? (await currentParent());
}

function refused(event: string, error: unknown): { ok: false; reason: "failed" } {
  if (error instanceof AccessDeniedError || error instanceof InvalidInputError) {
    serverLog.log("warn", event, { error: errorName(error) });
    return { ok: false, reason: "failed" };
  }
  throw error;
}

/** Save the page's words. `personalInfo` tells the editor to show the gentle prompt. */
export async function savePageTextAction(input: unknown): Promise<PageTextResult> {
  const parsed = textInput.safeParse(input);
  if (!parsed.success) return { ok: false, reason: "failed" };
  const actor = await sessionActor();
  if (!actor) return { ok: false, reason: "signed_out" };
  const { db } = await getBindings();
  try {
    const { pageId, text, scribeFor } = parsed.data;
    const saved = await updatePageText({ db, actor }, pageId, text, scribeFor === undefined ? {} : { scribeFor });
    return { ok: true, personalInfo: saved.textCheck.personalInfo };
  } catch (error) {
    if (error instanceof InvalidInputError && error.field === "credit") {
      serverLog.log("warn", "page.text_refused", { error: errorName(error), reason: "credit" });
      return { ok: false, reason: "credit" };
    }
    return refused("page.text_refused", error);
  }
}

/** Save the page's layout. */
export async function savePageLayoutAction(input: unknown): Promise<PageLayoutResult> {
  const parsed = layoutInput.safeParse(input);
  if (!parsed.success) return { ok: false, reason: "failed" };
  const actor = await sessionActor();
  if (!actor) return { ok: false, reason: "signed_out" };
  const { db } = await getBindings();
  try {
    await updatePageLayout({ db, actor }, parsed.data.pageId, parsed.data.layout);
    return { ok: true };
  } catch (error) {
    return refused("page.layout_refused", error);
  }
}
