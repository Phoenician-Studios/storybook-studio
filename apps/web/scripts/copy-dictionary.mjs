// Copies the Hunspell en-US dictionary into public/dictionaries so the
// editor's spellcheck worker can load it from our own origin. Spellcheck runs
// in the browser: the child's words are never sent anywhere to be checked.
// Runs before `dev` and `build` (npm pre-scripts).
import { copyFileSync, mkdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

// The package only exports its entry point; the .aff and .dic files sit beside it.
const source = path.dirname(fileURLToPath(import.meta.resolve("dictionary-en")));
const target = path.join(import.meta.dirname, "..", "public", "dictionaries");

mkdirSync(target, { recursive: true });
copyFileSync(path.join(source, "index.aff"), path.join(target, "en-US.aff"));
copyFileSync(path.join(source, "index.dic"), path.join(target, "en-US.dic"));
copyFileSync(path.join(source, "license"), path.join(target, "en-US.LICENSE.txt"));
