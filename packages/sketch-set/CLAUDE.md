# packages/sketch-set/CLAUDE.md

The synthetic sketch set for evaluating Magic Polish image models (SS-56; read [README.md](README.md)). The root `CLAUDE.md` rules apply here in full.

## Rules for this package

- **Synthetic only, made by this code.** Never add a real child's drawing, photo, name or voice, an AI model's output, or any stock, traced or downloaded image, not even as a texture or a reference. Every pixel comes from `src/` and a seed.
- **No names, words or faces.** "Writing" is irregular waves (`pseudoWriting`), never letters. Faces are dots and a curve. Keep it that way when you add subjects.
- **Action themes stay benign** (`src/actions.ts`, SS-203). No blood, gore or injury, nothing that harms a person, swords point up and never at anyone, red splashes are paint. This set is for false positives only: never add a picture meant to be caught.
- **Deterministic.** All randomness goes through `Rng` (forked per stage) and the seeded noise. No `Math.random`, dates or environment in the output.
- **Changed a picture? Regenerate and version.** Run `npm run sketch-set:generate`, bump `GENERATOR_VERSION` in `src/catalog.ts`, and commit `manifest.json`. The tests fail if the sample hashes no longer match.
- **Eval only.** Nothing in `apps/`, `workers/` or another package may import this one (tested), and `out/` is never committed or copied into a bundle.
- **Coverage is a test.** Add items through the schedule in `src/catalog.ts`, after the existing ones, so their ids, seeds and pixels don't change (tested for the first 60); keep at least 50 pictures, both media, every style band, subject and edge case.

## Commands (run from the repo root)

| Task | Command |
|---|---|
| Generate the pictures into `packages/sketch-set/out/` | `npm run sketch-set:generate` |
| Check every picture against `manifest.json` | `npm run sketch-set:verify` |
| Tests / lint / typecheck | `npm test` / `npm run lint` / `npm run typecheck` |
