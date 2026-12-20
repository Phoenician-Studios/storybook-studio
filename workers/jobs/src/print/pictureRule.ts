import type { PrintPictureRule } from "@storybook-studio/db/access";
import type { FlagEvaluator } from "@storybook-studio/flags";

// The print job's picture rule (SS-184). While image moderation is switched
// on for a family, every picture its book shows must have passed moderation
// before it prints: an `unchecked` drawing (saved, or approved, before the
// switch-on) holds the job like a held or blocked picture does. That is the
// web app's release rule (`releasePictureOptions`, apps/web/lib/moderation).
//
// The switch here is the family's `image-moderation` flag on its own. The web
// app also needs a configured, signed vendor before it counts moderation as
// on; the jobs Worker has no vendor settings, and doesn't need them: it never
// checks an image, it only refuses to print one that hasn't passed. So a flag
// turned on before the vendor is set up holds print jobs (fail closed) rather
// than printing unchecked pictures. The switch-on steps in
// docs/image-moderation.md set up the vendor first.
//
// The flags package treats a flag it can't evaluate as off (its fail-safe
// rule), as the web app does: see "Known limits" in docs/image-moderation.md.

/** The print picture rule from a lazily built flag evaluator. Built once per job, asked on each gate check. */
export function printPictureRule(flags: () => Promise<FlagEvaluator>): PrintPictureRule {
  let evaluator: Promise<FlagEvaluator> | null = null;
  return async ({ familyId }) => {
    evaluator ??= flags();
    return (await (await evaluator).isEnabled("image-moderation", familyId)) ? { picturesMustPass: true } : {};
  };
}
