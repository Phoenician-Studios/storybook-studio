/** Messages between the editor and the spellcheck worker. */
export type SpellQuestion =
  | { readonly kind: "misspelled"; readonly words: readonly string[] }
  | { readonly kind: "suggest"; readonly word: string };

export type SpellRequest = SpellQuestion & { readonly id: number };

export type SpellResponse =
  | { readonly id: number; readonly ok: true; readonly words: string[] }
  | { readonly id: number; readonly ok: false };

/** Where the worker loads the dictionary from: our own origin (scripts/copy-dictionary.mjs). */
export const DICTIONARY_URLS = {
  aff: "/dictionaries/en-US.aff",
  dic: "/dictionaries/en-US.dic",
} as const;

export function isSpellRequest(value: unknown): value is SpellRequest {
  if (typeof value !== "object" || value === null) return false;
  const v = value as Record<string, unknown>;
  if (typeof v.id !== "number") return false;
  if (v.kind === "misspelled") {
    return Array.isArray(v.words) && v.words.every((w) => typeof w === "string");
  }
  return v.kind === "suggest" && typeof v.word === "string";
}

export function isSpellResponse(value: unknown): value is SpellResponse {
  if (typeof value !== "object" || value === null) return false;
  const v = value as Record<string, unknown>;
  if (typeof v.id !== "number") return false;
  if (v.ok === false) return true;
  return v.ok === true && Array.isArray(v.words) && v.words.every((w) => typeof w === "string");
}
