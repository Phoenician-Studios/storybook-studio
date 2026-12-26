import { aiLevelAllows, aiOutputLabel, storylinesProvider } from "@storybook-studio/ai";
import { AccessDeniedError, getStorylinesSource, type AccessContext } from "@storybook-studio/db/access";
import type { AiLabelView } from "@/components/ai/types";
import { aiDemoModeOn, aiHelperOpenFor } from "@/lib/ai/server";
import type { StorylinesView } from "./types";

/** The label on every AI storyline, and on every card made from one. */
export function storylinesLabel(): AiLabelView {
  const label = aiOutputLabel("storylines");
  return { text: label.text, kidText: label.kidText };
}

/**
 * What the board planner shows of AI storylines (SS-239): the label its cards
 * may need, and whether to offer the button (AI level Full, consent, the
 * helper switched on). This only hides the button: the server action and the
 * AI client check everything again.
 */
export async function loadStorylinesView(ctx: AccessContext, familyId: string, bookId: string): Promise<StorylinesView> {
  const canAsk = await mayAsk(ctx, familyId, bookId);
  return { label: storylinesLabel(), canAsk, demo: canAsk && (await aiDemoModeOn()) };
}

async function mayAsk(ctx: AccessContext, familyId: string, bookId: string): Promise<boolean> {
  // First, so a family without the helper isn't asked for (and audited) an AI-level read.
  if (!(await aiHelperOpenFor("storylines", storylinesProvider, familyId))) return false;
  try {
    return aiLevelAllows((await getStorylinesSource(ctx, { bookId })).aiLevel, "storylines");
  } catch (error) {
    if (error instanceof AccessDeniedError) return false;
    throw error;
  }
}
