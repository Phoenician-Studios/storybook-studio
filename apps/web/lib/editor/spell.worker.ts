/// <reference lib="webworker" />
// Spellcheck worker: loads the dictionary from our own origin and answers the
// editor's questions. The child's words stay on the device.
import { createDictionarySpeller, type Speller } from "./speller";
import { DICTIONARY_URLS, isSpellRequest, type SpellResponse } from "./spell-protocol";

declare const self: DedicatedWorkerGlobalScope;

async function loadSpeller(): Promise<Speller> {
  const [aff, dic] = await Promise.all([
    fetch(DICTIONARY_URLS.aff).then((r) => r.text()),
    fetch(DICTIONARY_URLS.dic).then((r) => r.text()),
  ]);
  return createDictionarySpeller(aff, dic);
}

const ready = loadSpeller();

self.addEventListener("message", async (event: MessageEvent<unknown>) => {
  const request = event.data;
  if (!isSpellRequest(request)) return;
  let response: SpellResponse;
  try {
    const speller = await ready;
    const words =
      request.kind === "misspelled"
        ? await speller.misspelled(request.words)
        : await speller.suggest(request.word);
    response = { id: request.id, ok: true, words };
  } catch {
    // No dictionary means no hints. The editor keeps working either way.
    response = { id: request.id, ok: false };
  }
  self.postMessage(response);
});
