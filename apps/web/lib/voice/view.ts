import { AccessDeniedError, authorizeDictation, getScribeOptions, type AccessContext, type ScribeOptions } from "@storybook-studio/db/access";
import { voiceTypingOpen } from "./server";

// What the page editor shows for voice typing and scribe mode (SS-72).
// Display only: the endpoint and the save check everything again.

/**
 * Whether to show "Say my words": the person may dictate here (`page.dictate`:
 * may write the page, VPC, the voice_input toggle) and voice typing is on for
 * the book's family (the `voice-to-text` flag and a signed speech vendor;
 * today it is off everywhere). Asked only when `canDictate` is true, so no
 * denial is audited for an ordinary page view.
 */
export async function loadVoiceTypingView(ctx: AccessContext, pageId: string, canDictate: boolean): Promise<boolean> {
  if (!canDictate) return false;
  try {
    const scope = await authorizeDictation(ctx, pageId);
    return await voiceTypingOpen(scope.familyId);
  } catch (error) {
    if (error instanceof AccessDeniedError) return false;
    throw error;
  }
}

/** Scribe mode for the family's parent in a parent session; null for everyone else. */
export async function loadScribeView(ctx: AccessContext, pageId: string, canWrite: boolean): Promise<ScribeOptions | null> {
  if (ctx.actor.kind !== "parent" || !canWrite) return null;
  const options = await getScribeOptions(ctx, pageId);
  return options.available ? options : null;
}
