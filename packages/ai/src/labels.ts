import type { AiFeature } from "./features";
import type { AiProviderId } from "./providers";

// Every AI output carries a visible label and its provenance (CLAUDE.md:
// label all AI output; Interim legal positions, SS-117). The UI shows the
// icon plus text, never color alone, and the label can be read aloud.

export interface AiOutputLabel {
  /** Icon name in the UI kit. */
  readonly icon: "ai-helper";
  /** Parent-facing text. */
  readonly text: string;
  /** Kid-facing text, also read aloud. */
  readonly kidText: string;
}

export interface AiProvenance {
  readonly feature: AiFeature;
  readonly provider: AiProviderId;
  readonly model: string;
  /** ISO 8601 time the output was generated. */
  readonly generatedAt: string;
}

const readAloudLabel: AiOutputLabel = { icon: "ai-helper", text: "Computer voice", kidText: "A computer is reading this." };
// The whole picture is the computer's, so the kid text doesn't say "helped" (SS-237).
const pagePictureLabel: AiOutputLabel = { icon: "ai-helper", text: "AI helper", kidText: "A computer made this picture." };
const defaultLabel: AiOutputLabel = { icon: "ai-helper", text: "AI helper", kidText: "A computer helped with this." };

export function aiOutputLabel(feature: AiFeature): AiOutputLabel {
  if (feature === "read_aloud") return readAloudLabel;
  return feature === "page_picture" ? pagePictureLabel : defaultLabel;
}
