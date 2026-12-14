import type { JuniorStep } from "./story-plan";

/**
 * Pre-recorded audio for each card's question, served from our own origin
 * (plan: no TTS vendor and no browser speech, so nothing leaves the device).
 * Empty until the recordings exist: who records them is an open question in
 * the plan. A card shows "Hear it" only when its file is listed here.
 */
export const promptAudio: Partial<Readonly<Record<JuniorStep, string>>> = {};
