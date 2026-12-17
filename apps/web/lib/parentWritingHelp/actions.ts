"use server";

import { AiOutputBlockedError, AiProviderError, AiRefusedError, AiUseLogError, askParentWritingHelp, maxWritingHelpPassageLength } from "@storybook-studio/ai";
import { AccessDeniedError, InvalidInputError, getAiLevelForPage, getParentWritingHelpSource } from "@storybook-studio/db/access";
import { z } from "zod";
import { aiClientFor } from "@/lib/ai/server";
import { currentChild, currentParent } from "@/lib/auth";
import { getBindings } from "@/lib/bindings";
import { errorName, serverLog } from "@/lib/log";
import { writingHelpKindOptions, type ParentWritingHelpActionResult } from "./types";

// Parent-mode writing help (SS-80): structure, rhyme or editing ideas on one
// page of a parent-authored book, or a passage of it. Never a whole book: the
// input is one page and, at most, a passage that must already be on that
// page, so every call starts from the parent's own saved words.
//
// On the server, in order:
//   1. The actor is the verified parent session. A kid-mode device is
//      refused (`currentParent()` is null there, and a kid-mode child is
//      checked first). A child is never the actor here.
//   2. `getParentWritingHelpSource` (`page.useParentWritingHelp`: the
//      family's parent, VPC, ai_features consent; and a book in parent mode)
//      gives the page's saved words.
//   3. `getAiLevelForPage` (`aiAccess.read`) gives the AI level and where
//      the call lands. Off stops here.
//   4. A passage, if given, must be part of those words.
//   5. `askParentWritingHelp` with the request's AI client: the client
//      checks the level again, the flags (`ai-helpers`,
//      `ai-parent-writing-help`) and the quota, refuses a call carrying a
//      child, moderates the output and logs the call in the book's AI-use
//      log; the help keeps only short per-passage suggestions.
//
// The suggestions are only shown. Nothing here writes to the page.
// Refusals come back as one generic "unavailable". Only the error name or
// the refusal reason is logged, never the words or the suggestions.

const input = z
  .object({
    pageId: z.string().min(1).max(64),
    kind: z.enum(writingHelpKindOptions),
    passage: z.string().max(maxWritingHelpPassageLength).optional(),
  })
  .strict();

const unavailable = { ok: false, reason: "unavailable" } as const;

export async function askParentWritingHelpAction(raw: unknown): Promise<ParentWritingHelpActionResult> {
  const parsed = input.safeParse(raw);
  if (!parsed.success) return unavailable;
  // Never in kid mode: the child on the device is checked first.
  if (await currentChild()) return unavailable;
  const actor = await currentParent();
  if (!actor) return { ok: false, reason: "signed_out" };
  const { pageId, kind } = parsed.data;
  const { db } = await getBindings();
  const ctx = { db, actor };

  try {
    const source = await getParentWritingHelpSource(ctx, { pageId });
    const { aiLevel, scope } = await getAiLevelForPage(ctx, { pageId });
    if (aiLevel !== "light" && aiLevel !== "full") return unavailable;
    if (scope.childProfileId !== null || scope.familyId !== source.scope.familyId || scope.bookId !== source.scope.bookId) return unavailable;

    const passage = parsed.data.passage?.trim();
    if (passage !== undefined && passage.length > 0 && !source.text.includes(passage)) return { ok: false, reason: "not_on_page" };
    const words = passage !== undefined && passage.length > 0 ? passage : source.text;

    const client = await aiClientFor(actor);
    const result = await askParentWritingHelp(client, { context: { ...scope, pageId }, kind, passage: words }, { logger: serverLog });
    const label = (l: { text: string; kidText: string }) => ({ text: l.text, kidText: l.kidText });
    switch (result.kind) {
      case "suggestions":
        return { ok: true, suggestions: result.suggestions, note: null, label: label(result.label) };
      case "none":
        return { ok: true, suggestions: [], note: result.text, label: label(result.label) };
      case "needs_words":
        return { ok: false, reason: "needs_words" };
      case "too_long":
        return { ok: false, reason: "too_long" };
      case "stood_down":
        return { ok: false, reason: "personal_details" };
    }
  } catch (error) {
    if (error instanceof AiRefusedError) {
      serverLog.log("warn", "parent_writing_help.refused", { reason: error.reason });
      return unavailable;
    }
    if (
      error instanceof AccessDeniedError ||
      error instanceof InvalidInputError ||
      error instanceof AiOutputBlockedError ||
      error instanceof AiProviderError ||
      error instanceof AiUseLogError
    ) {
      serverLog.log("warn", "parent_writing_help.failed", { error: errorName(error) });
      return unavailable;
    }
    throw error;
  }
}
