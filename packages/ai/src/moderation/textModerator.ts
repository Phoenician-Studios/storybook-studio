import { atLeast, type ModerationSeverity } from "./categories";
import type { TextClassifier } from "./classifier";
import { scanText } from "./scan";
import type { AiModerator } from "../hooks";

// The real moderator for AI text output (SS-159), wired into every AI client
// by `createServerAiClient`. For each text output, in order:
//
//   1. the local checks (scan.ts): personal information and the word list;
//   2. the classifier behind AI Gateway, when one is wired (none is until a
//      vendor's terms are signed, SS-116).
//
// A finding gives a "flag" verdict: the client drops the output, records the
// flag for the admin review queue (SS-110) and returns the safe fallback.
// Anything the moderator can't check gives "block" (withheld): image and
// audio output (image output goes to the image moderator instead, SS-107:
// image/output.ts), empty or over-long text.
// A failing classifier throws, which the client also treats as withheld.

export interface TextModeratorOptions {
  /** The model-based step. Null or absent: local checks only. */
  readonly classifier?: TextClassifier | null;
  /** The lowest severity that flags. Default "low": AI output is held to the strictest bar. */
  readonly flagAtOrAbove?: ModerationSeverity;
}

export function createTextModerator(options: TextModeratorOptions = {}): AiModerator {
  const classifier = options.classifier ?? null;
  const threshold = options.flagAtOrAbove ?? "low";

  return {
    async moderate(output, context) {
      if (output.kind !== "text") return { decision: "block", category: "no_moderator_for_output_kind" };
      const text = output.text;
      if (text.trim().length === 0) return { decision: "block", category: "empty_output" };

      let scan;
      try {
        scan = scanText(text);
      } catch {
        return { decision: "block", category: "output_too_long" };
      }
      if (scan.worst !== null && atLeast(scan.worst.severity, threshold)) {
        return { decision: "flag", category: scan.worst.category, severity: scan.worst.severity, source: "local" };
      }

      if (classifier === null) return { decision: "allow" };
      const verdict = await classifier.classify(text, context);
      if (verdict.flagged && atLeast(verdict.severity, threshold)) {
        return { decision: "flag", category: verdict.category, severity: verdict.severity, source: "classifier" };
      }
      return { decision: "allow" };
    },
  };
}
