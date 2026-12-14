import type { Speller } from "./speller";
import { isSpellResponse, type SpellQuestion, type SpellRequest } from "./spell-protocol";

type Pending = (words: string[]) => void;

/**
 * A speller that runs in a web worker, so checking a long page never blocks
 * typing. If the worker fails, it reports no misspellings and no suggestions.
 */
export function createWorkerSpeller(): { speller: Speller; dispose: () => void } {
  const worker = new Worker(new URL("./spell.worker.ts", import.meta.url), { type: "module" });
  const pending = new Map<number, Pending>();
  let nextId = 1;

  worker.addEventListener("message", (event: MessageEvent<unknown>) => {
    const response = event.data;
    if (!isSpellResponse(response)) return;
    const resolve = pending.get(response.id);
    pending.delete(response.id);
    resolve?.(response.ok ? response.words : []);
  });

  const ask = (question: SpellQuestion): Promise<string[]> =>
    new Promise((resolve) => {
      const id = nextId++;
      pending.set(id, resolve);
      const request: SpellRequest = { ...question, id };
      worker.postMessage(request);
    });

  return {
    speller: {
      misspelled: (words) => ask({ kind: "misspelled", words }),
      suggest: (word) => ask({ kind: "suggest", word }),
    },
    dispose: () => {
      worker.terminate();
      for (const resolve of pending.values()) resolve([]);
      pending.clear();
    },
  };
}

let shared: Speller | undefined;

/**
 * One speller per browser tab, created on first use (so never during server
 * rendering). Its methods are only called from effects and event handlers.
 */
export const browserSpeller: Speller = {
  misspelled: (words) => (shared ??= createWorkerSpeller().speller).misspelled(words),
  suggest: (word) => (shared ??= createWorkerSpeller().speller).suggest(word),
};
