import type { AiModerator } from "../../hooks";
import type { ImageModerator } from "./moderator";

// Moderation of every AI output (CLAUDE.md: moderate all AI output). Text
// goes to the text moderator (SS-159); an image goes to the image moderator
// (SS-107), checked like an upload before anyone sees it.
//
// Audio is only ever read-back (SS-78): text-to-speech of the page's own
// words, which the client sends as fixed SSML around exactly those words
// (client.ts refuses anything else). The audio says what the words say, so
// the words are what is checked, with the same text moderator and the same
// bar as any AI text output (a finding at any severity). Words that don't
// pass mean the audio is withheld; no moderation flag is filed, because the
// words are the child's own and the story-text filter (SS-106) already
// covers them when they are saved. Any other audio is withheld.
//
// An image is released only when it `passed`; its note for the parent, if
// any (SS-205), goes with it. `flagged` is a flag verdict:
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
    async moderate(output, context, source) {
      if (output.kind === "audio") {
        if (context.feature !== "read_aloud" || source?.kind !== "text") return { decision: "block", category: "no_moderator_for_output_kind" };
        const spoken = await deps.text.moderate({ kind: "text", text: source.text }, context);
        if (spoken.decision === "allow") return { decision: "allow" };
        return { decision: "block", category: spoken.decision === "flag" ? "spoken_words_not_cleared" : spoken.category };
      }
      if (output.kind !== "image") return deps.text.moderate(output, context);
      const result = await deps.image.check({ bytes: output.bytes, contentType: output.contentType }, { familyId: context.familyId });
      if (result.outcome === "passed") return result.note === undefined ? { decision: "allow" } : { decision: "allow", imageNote: result.note };
      if (result.outcome === "flagged") return { decision: "flag", category: result.category, severity: result.severity, source: "classifier" };
      return { decision: "block", category: `image_moderation_${result.reason}` };
    },
  };
}
