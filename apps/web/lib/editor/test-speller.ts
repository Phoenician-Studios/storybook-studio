import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createDictionarySpeller, type Speller } from "./speller";

/** The real en-US dictionary, read from node_modules, for tests. */
export function loadTestSpeller(): Speller {
  const dir = path.dirname(fileURLToPath(import.meta.resolve("dictionary-en")));
  return createDictionarySpeller(
    readFileSync(path.join(dir, "index.aff")),
    readFileSync(path.join(dir, "index.dic")),
  );
}
