"use server";

import { AiOutputBlockedError, AiProviderError, AiRefusedError, AiUseLogError, askWordHelper, wordHelperKinds } from "@storybook-studio/ai";
import { AccessDeniedError, InvalidInputError, getAiLevelForPage, listPages, recordWordHelperAccepted } from "@storybook-studio/db/access";
import type { Actor } from "@storybook-studio/policy";
import { z } from "zod";
import { aiClientFor } from "@/lib/ai/server";
import { currentChild, currentParent } from "@/lib/auth";
import { getBindings } from "@/lib/bindings";
import { errorName, serverLog } from "@/lib/log";
import type { AcceptWordSuggestionResult, WordHelperActionResult } from "./types";

// The word helper (SS-78): spelling and "a stronger word" suggestions for
// words the child already wrote. Two actions:
//
// `askWordHelperAction`: the only input is the page and which kind of help.
// No free text, no word picked by the client: the helper reads the page's
// saved words, so every call starts from the child's own words. On the
// server, in order:
//   1. `getAiLevelForPage` (`aiAccess.read`: VPC, the family's ai_features
//      consent, may change the page) gives the AI level and where the call
//      lands. Off stops here.
//   2. The page's saved words, read as the book (`book.read`). The editor
//      flushes unsaved words before it asks.
//   3. `askWordHelper` with the request's AI client (`aiClientFor`): the
//      client checks the level again (Light or Full), the flags and the
//      quota, moderates the output and logs the call in the book's AI-use
//      log; the helper keeps only single-word offers for words on the page.
// The answer is offers only. Nothing here changes the page.
//
// `acceptWordSuggestionAction`: the child tapped "Use" on an offer. It takes
// the page only and logs the tap in the book's AI-use log
// (`recordWordHelperAccepted`, `aiUse.record`: only after that person's own
// word helper call on that page). The editor changes the word only after
// this says ok, and saves it like any typed word.
//
// The actor is the verified session (the kid-mode child first, else the
// parent), never the request. Every refusal or failure comes back as one
// friendly "not available right now": never the reason. Only the error name
// or the refusal reason is logged, never the words or the suggestions.

const askInput = z.object({ pageId: z.string().min(1).max(64), kind: z.enum(wordHelperKinds) }).strict();
const acceptInput = z.object({ pageId: z.string().min(1).max(64) }).strict();

async function sessionActor(): Promise<Actor | null> {
  return (await currentChild()) ?? (await currentParent());
}

const unavailable = { ok: false, reason: "unavailable" } as const;

export async function askWordHelperAction(raw: unknown): Promise<WordHelperActionResult> {
  const parsed = askInput.safeParse(raw);
  if (!parsed.success) return unavailable;
  const actor = await sessionActor();
  if (!actor) return { ok: false, reason: "signed_out" };
  const { pageId, kind } = parsed.data;
  const { db } = await getBindings();
  const ctx = { db, actor };

  try {
    const { aiLevel, scope } = await getAiLevelForPage(ctx, { pageId });
    if (aiLevel !== "light" && aiLevel !== "full") return unavailable;
    const page = (await listPages(ctx, scope.bookId)).find((p) => p.id === pageId);
    if (!page) return unavailable;
    const client = await aiClientFor(actor);
    const result = await askWordHelper(client, { context: { ...scope, pageId }, kind, childText: page.text }, { logger: serverLog });
    if (result.kind === "needs_words") return { ok: false, reason: "needs_words" };
    if (result.kind === "stood_down") return unavailable;
    const label = { text: result.label.text, kidText: result.label.kidText };
    if (result.kind === "none") return { ok: true, kind: "none", text: result.text, label };
    return { ok: true, kind: "suggestions", suggestions: result.suggestions.map(({ from, to }) => ({ from, to })), label };
  } catch (error) {
    if (error instanceof AiRefusedError) {
      serverLog.log("warn", "word_helper.refused", { reason: error.reason });
      return unavailable;
    }
    if (
      error instanceof AccessDeniedError ||
      error instanceof InvalidInputError ||
      error instanceof AiOutputBlockedError ||
      error instanceof AiProviderError ||
      error instanceof AiUseLogError
    ) {
      serverLog.log("warn", "word_helper.failed", { error: errorName(error) });
      return unavailable;
    }
    throw error;
  }
}

export async function acceptWordSuggestionAction(raw: unknown): Promise<AcceptWordSuggestionResult> {
  const parsed = acceptInput.safeParse(raw);
  if (!parsed.success) return unavailable;
  const actor = await sessionActor();
  if (!actor) return { ok: false, reason: "signed_out" };
  const { db } = await getBindings();
  try {
    await recordWordHelperAccepted({ db, actor }, { pageId: parsed.data.pageId, occurredAt: new Date() });
    return { ok: true };
  } catch (error) {
    if (error instanceof AccessDeniedError || error instanceof InvalidInputError) {
      serverLog.log("warn", "word_helper.accept_refused", { error: errorName(error) });
      return unavailable;
    }
    throw error;
  }
}
