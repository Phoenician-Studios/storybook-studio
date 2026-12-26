"use server";

import { AiOutputBlockedError, AiProviderError, AiRefusedError, AiUseLogError, aiLevelAllows, askStorylines } from "@storybook-studio/ai";
import { AccessDeniedError, InvalidInputError, getStorylinesSource } from "@storybook-studio/db/access";
import { z } from "zod";
import { aiClientFor } from "@/lib/ai/server";
import { currentChild, currentParent } from "@/lib/auth";
import { getBindings } from "@/lib/bindings";
import { errorName, serverLog } from "@/lib/log";
import { plannerPlanFrom } from "@/lib/planner/plans";
import { storylinesPlanFrom } from "./plan";
import type { StorylinesResult } from "./types";

// AI storylines (SS-239, owner decision 2026-12-26): at AI level Full, a few
// plots to pick from, made from the book's saved character, setting and kind
// of story. Offered, never applied, and never stored.
//
// On the server, in order:
//   1. The actor is the verified session (the kid-mode child first, else the
//      parent). The request names only the book.
//   2. `getStorylinesSource` (`book.update`, and `aiAccess.read`: VPC and
//      ai_features consent; a parent board is the family's parent's) gives the
//      plan as saved in D1 and the AI level. Below Full stops here, and so
//      does a book without pages: the AI-use log needs one to land on.
//   3. `askStorylines` with the request's AI client: the client checks the
//      level again, the flags (`ai-helpers`, `ai-storylines`) and the quota,
//      moderates the answer and logs the call in the book's AI-use log.
//
// The parts the author picks come back as cards of their own plan, through the
// planner's ordinary save. Refusals come back as fixed reasons; only the error
// name or refusal reason is logged, never the plan or the storylines.

const input = z.object({ bookId: z.string().min(1).max(64) }).strict();
const unavailable = { ok: false, reason: "unavailable" } as const;

export async function askStorylinesAction(raw: unknown): Promise<StorylinesResult> {
  const parsed = input.safeParse(raw);
  if (!parsed.success) return unavailable;
  const { bookId } = parsed.data;
  const actor = (await currentChild()) ?? (await currentParent());
  if (!actor) return { ok: false, reason: "signed_out" };
  const { db } = await getBindings();
  try {
    const { aiLevel, scope, pageId, plan: saved, parentMode } = await getStorylinesSource({ db, actor }, { bookId });
    if (!aiLevelAllows(aiLevel, "storylines") || scope.bookId !== bookId || pageId === null) return unavailable;
    if (saved === null) return { ok: false, reason: "needs_basics" };
    const plan = plannerPlanFrom(saved, parentMode);
    // The Junior picture cards already are the plot.
    if (plan.structure === "junior_spine") return unavailable;

    const client = await aiClientFor(actor);
    const result = await askStorylines(client, { context: { ...scope, pageId }, plan: storylinesPlanFrom(plan) }, { logger: serverLog });
    switch (result.kind) {
      case "storylines":
        return { ok: true, storylines: result.storylines };
      case "none":
      case "needs_basics":
      case "too_long":
        return { ok: false, reason: result.kind };
      case "stood_down":
        return { ok: false, reason: "check_words" };
    }
  } catch (error) {
    if (error instanceof AiRefusedError) {
      serverLog.log("warn", "storylines.refused", { reason: error.reason });
      return unavailable;
    }
    if (
      error instanceof AccessDeniedError ||
      error instanceof InvalidInputError ||
      error instanceof AiOutputBlockedError ||
      error instanceof AiProviderError ||
      error instanceof AiUseLogError
    ) {
      serverLog.log("warn", "storylines.failed", { error: errorName(error) });
      return unavailable;
    }
    throw error;
  }
}
