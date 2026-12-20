import { openAiMagicPolish } from "./openai";
import type { MagicPolishImageProvider } from "./provider";

/**
 * The image models Magic Polish can call, by provider (SS-83). OpenAI only,
 * for the staging demo; SS-59 adds or replaces the launch vendor here. The
 * client checks every Magic Polish request against its provider's adapter.
 */
export const magicPolishAdapters: Readonly<Partial<Record<string, MagicPolishImageProvider>>> = {
  openai: openAiMagicPolish,
};

/** The adapter the pipeline uses today. */
export const defaultMagicPolishAdapter: MagicPolishImageProvider = openAiMagicPolish;

export function magicPolishAdapterFor(provider: string): MagicPolishImageProvider | null {
  return Object.hasOwn(magicPolishAdapters, provider) ? (magicPolishAdapters[provider] ?? null) : null;
}
