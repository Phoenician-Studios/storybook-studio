# packages/text-scan/CLAUDE.md

The local text checks: normalisation (NFKC, lookalike folding, leetspeak, spaced letters), personal-information detection and the maintained word list with category and severity. Built for AI output moderation (SS-159) and shared since SS-106 with the story-text filters, so both use one list. The root `CLAUDE.md` rules apply here in full.

## Layout

| Path | What |
|---|---|
| `src/scan.ts` | `scanText`: every finding and the worst one. Refuses text over `maxScannedTextLength` (RangeError) rather than checking part of it |
| `src/mask.ts` | `maskPersonalInfo` (SS-103): the text with every sentence that holds personal information replaced, for a copy that leaves the family |
| `src/normalize.ts` | Normalisation and tokenising (exported as `@storybook-studio/text-scan/normalize` for tests) |
| `src/personalInfo.ts` | Phones, emails, URLs, handles, addresses, ZIP codes, schools, full names, questions asking for details (exported as `@storybook-studio/text-scan/personalInfo` for tests) |
| `src/unsafeContent.ts`, `src/wordList.ts` | The word list and its matcher |
| `src/categories.ts` | The categories and severities. packages/db `moderationCategories` must contain every category (a test in apps/web checks it) |

## Users

| Caller | Threshold |
|---|---|
| packages/ai `createTextModerator` (AI output, SS-159) | `low`: any finding drops the output |
| packages/db `storyText.ts` (the child's own words, SS-106) | `medium`: the low tier ("stupid", "hell") doesn't hold a book |
| packages/db `shareLinks.ts` (a shared copy, SS-103) | `maskPersonalInfo`: any personal-information finding |

## Rules

- **Pure functions only.** No I/O, no logging, no vendor, no clock. Callers decide what to store; findings carry rule names and categories, never the matched text.
- **No backtracking regexes.** Scanners walk the text once; any regex tests one short chunk, anchored, with classes that can't overlap.
- **A word-list or detector change** comes with synthetic sentences in `packages/ai/test/moderation.test.ts`, the full detector suite. This package's `test/` checks its own surface. Never put real children's names or details in either.
- Don't fork this code into another package: import it.

## Commands (run from the repo root)

| Task | Command |
|---|---|
| Tests | `npm test --workspace packages/text-scan` (and `--workspace packages/ai` for the detector suite) |
| Lint / typecheck | `npm run lint` / `npm run typecheck` |
