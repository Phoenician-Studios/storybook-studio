import { flushPendingSaves } from "./pendingSaves";

/** The longest a tap waits for the last save before moving on anyway. */
export const MAX_SAVE_WAIT_MS = 2000;

/**
 * Send what's waiting before moving to another screen. False only when a save
 * failed: its work is still only on this screen. A slow save never holds
 * anyone here; it carries on, and the screen sends its unsaved work again as
 * it closes.
 */
export async function saveBeforeLeaving(): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const tooLong = new Promise<boolean>((resolve) => {
    timer = setTimeout(() => resolve(true), MAX_SAVE_WAIT_MS);
  });
  const landed = await Promise.race([flushPendingSaves().catch(() => false), tooLong]);
  clearTimeout(timer);
  return landed;
}
