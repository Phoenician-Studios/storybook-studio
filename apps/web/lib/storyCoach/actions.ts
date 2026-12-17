"use server";

import { AiOutputBlockedError, AiProviderError, AiRefusedError, AiUseLogError, askStoryCoach } from "@storybook-studio/ai";
import { AccessDeniedError, InvalidInputError, getAiLevelForPage, listPages } from "@storybook-studio/db/access";
import type { Actor } from "@storybook-studio/policy";
import { z } from "zod";
import { aiClientFor } from "@/lib/ai/server";
import { currentChild, currentParent } from "@/lib/auth";
import { getBindings } from "@/lib/bindings";
import { errorName, serverLog } from "@/lib/log";
import type { StoryCoachActionResult } from "./types";

// "Help me" (SS-77): the Story Coach asks the child one open question about
// their own words on the page. The only input is the page: no free text, no
// chat. The actor is the verified session (the kid-mode child first, else the
// parent), never the request.
//
// On the server, in order:
//   1. `getAiLevelForPage` (`aiAccess.read`: VPC, the family's ai_features
//      consent, may change the page) gives the AI level and where the call
//      lands (family, book, acting child). Off stops here.
//   2. The page's saved words, read as the book (`book.read`). The editor
//      flushes unsaved words before it asks.
//   3. `askStoryCoach` with the request's AI client (`aiClientFor`): the
//      client checks the level again (Light or Full), the flags and the
//      quota, moderates the output and logs the call in the book's AI-use
//      log; the coach keeps only open questions and asks again otherwise.
//
// Every refusal or failure comes back as one friendly "not available right
// now": never the reason. Only the error name or the refusal reason is
// logged, never the words or the question.

const input = z.object({ pageId: z.string().min(1).max(64) }).strict();

async function sessionActor(): Promise<Actor | null> {
  return (await currentChild()) ?? (await currentParent());
}

const unavailable = { ok: false, reason: "unavailable" } as const;

export async function askStoryCoachAction(raw: unknown): Promise<StoryCoachActionResult> {
  const parsed = input.safeParse(raw);
  if (!parsed.success) return unavailable;
  const actor = await sessionActor();
  if (!actor) return { ok: false, reason: "signed_out" };
  const { pageId } = parsed.data;
  const { db } = await getBindings();
  const ctx = { db, actor };

  try {
    const { aiLevel, scope } = await getAiLevelForPage(ctx, { pageId });
    if (aiLevel !== "light" && aiLevel !== "full") return unavailable;
    const page = (await listPages(ctx, scope.bookId)).find((p) => p.id === pageId);
    if (!page) return unavailable;

    const client = await aiClientFor(actor);
    const result = await askStoryCoach(client, { context: { ...scope, pageId }, childText: page.text }, { logger: serverLog });
    if (result.kind === "needs_words") return { ok: false, reason: "needs_words" };
    if (result.kind === "stood_down") return unavailable;
    return { ok: true, question: { text: result.text, label: { text: result.label.text, kidText: result.label.kidText } } };
  } catch (error) {
    if (error instanceof AiRefusedError) {
      serverLog.log("warn", "story_coach.refused", { reason: error.reason });
      return unavailable;
    }
    if (
      error instanceof AccessDeniedError ||
      error instanceof InvalidInputError ||
      error instanceof AiOutputBlockedError ||
      error instanceof AiProviderError ||
      error instanceof AiUseLogError
    ) {
      serverLog.log("warn", "story_coach.failed", { error: errorName(error) });
      return unavailable;
    }
    throw error;
  }
}
