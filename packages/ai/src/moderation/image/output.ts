import type { AiModerator } from "../../hooks";
import type { ImageModerator } from "./moderator";

// Moderation of every AI output (CLAUDE.md: moderate all AI output). Text
// goes to the text moderator (SS-159); an image goes to the image moderator
// (SS-107), checked like an upload before anyone sees it. Audio has no
// moderator yet, so the text moderator withholds it.
//
// An image is released only when it `passed`. `flagged` is a flag verdict:
// the client drops the image, records the flag for the staff review queue
// (source `ai_output`) and withholds it (images have no fallback).
// `unavailable` (moderation switched off, no signed vendor, a failed call)
// withholds it. So while image moderation is off, no AI image is shown.

export interface OutputModeratorDeps {
  readonly text: AiModerator;
  readonly image: ImageModerator;
}

export function createOutputModerator(deps: OutputModeratorDeps): AiModerator {
  return {
    async moderate(output, context) {
      if (output.kind !== "image") return deps.text.moderate(output, context);
      const result = await deps.image.check({ bytes: output.bytes, contentType: output.contentType }, { familyId: context.familyId });
      if (result.outcome === "passed") return { decision: "allow" };
      if (result.outcome === "flagged") return { decision: "flag", category: result.category, severity: result.severity, source: "classifier" };
      return { decision: "block", category: `image_moderation_${result.reason}` };
    },
  };
}
