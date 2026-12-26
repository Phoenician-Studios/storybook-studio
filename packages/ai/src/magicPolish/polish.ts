import type { AiClient } from "../client";
import type { AiCallContext } from "../hooks";
import { defaultMagicPolishAdapter } from "./adapters";
import { makeImages, type ImageCallsResult } from "./imageCalls";
import type { MagicPolishDrawing, MagicPolishImageProvider } from "./provider";
import type { MagicPolishStyle } from "./styles";

// Magic Polish (SS-83; product plan §3.3a): from the child's own drawing,
// up to 3 polished versions in the style of the drawing. Each version is one
// call through the one AI client, so every gate applies to each: AI level
// Full and consent (the access check), the flags, the rate limits, image
// moderation of the output, the AI-use log and the label. Nothing here
// stores anything or chooses a version: the caller stores the released
// images as AI versions next to the original, and the picker (SS-84) opens
// on "Keep my drawing".

export interface PolishDrawingInput {
  /** Built from D1, never from client input or a queue message. */
  readonly context: AiCallContext;
  readonly drawing: MagicPolishDrawing;
  readonly style: MagicPolishStyle;
  /** How many versions to make (1 to 3). */
  readonly count: number;
  /** For tests and SS-59; defaults to the demo's OpenAI adapter. */
  readonly adapter?: MagicPolishImageProvider;
}

export async function polishDrawing(client: AiClient, input: PolishDrawingInput): Promise<ImageCallsResult> {
  if (input.context.feature !== "magic_polish") throw new TypeError("polishDrawing is Magic Polish only");
  const adapter = input.adapter ?? defaultMagicPolishAdapter;
  return makeImages(
    client,
    {
      context: input.context,
      childInput: { kind: "drawing", assetId: input.drawing.assetId },
      provider: adapter.provider,
      model: adapter.model,
      path: adapter.path,
      body: {},
      form: adapter.buildForm(input.drawing, input.style),
      readOutput: adapter.readOutput,
    },
    input.count,
  );
}
