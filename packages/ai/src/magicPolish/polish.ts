import { imageSizeBucket, type ImageSizeBucket } from "@storybook-studio/observability";
import type { AiClient, LabeledAiOutput } from "../client";
import { AiOutputBlockedError, AiProviderError, AiRefusedError, AiUseLogError, type AiRefusalReason } from "../errors";
import type { AiCallContext } from "../hooks";
import type { AiOutputLabel, AiProvenance } from "../labels";
import type { ImageModerationNote } from "../moderation/image/categories";
import type { MagicPolishImageType } from "./image";
import { defaultMagicPolishAdapter } from "./adapters";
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

export interface PolishedVersion {
  readonly image: { readonly bytes: Uint8Array; readonly contentType: MagicPolishImageType };
  readonly label: AiOutputLabel;
  readonly provenance: AiProvenance;
  /** What moderation noted for the parent on this image (SS-205). Store it with the version. */
  readonly imageNote?: ImageModerationNote;
}

/** One image the model returned: its size as a bucket only (SS-202), never the image or its exact size. */
export interface PolishOutputSize {
  readonly size: ImageSizeBucket;
  readonly outcome: "released" | "withheld";
}

export interface MagicPolishResult {
  /** Released versions: moderated, logged and labelled. */
  readonly versions: readonly PolishedVersion[];
  /** Calls the provider or gateway failed (network, 5xx, unreadable output): worth retrying later. */
  readonly failed: number;
  /** Outputs moderation dropped or couldn't check, or whose use couldn't be logged. Not retried. */
  readonly withheld: number;
  /** Set when the client refused before calling (AI level, consent, flags, quota, provider): nothing to retry now. */
  readonly refused: AiRefusalReason | null;
  /**
   * Every image the model returned, released or not, for the job's log and
   * metrics. One over 4 MB can't be moderated, so it is always `withheld`.
   */
  readonly outputs: readonly PolishOutputSize[];
}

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

function isImage(out: LabeledAiOutput): out is Extract<LabeledAiOutput, { outcome: "released" }> & { content: { kind: "image" } } {
  return out.outcome === "released" && out.content.kind === "image";
}

export async function polishDrawing(client: AiClient, input: PolishDrawingInput): Promise<MagicPolishResult> {
  if (input.context.feature !== "magic_polish") throw new TypeError("polishDrawing is Magic Polish only");
  const count = Math.trunc(input.count);
  if (count < 1 || count > 3) throw new RangeError("count must be 1 to 3");
  const adapter = input.adapter ?? defaultMagicPolishAdapter;

  const sizes: (ImageSizeBucket | null)[] = Array.from({ length: count }, () => null);
  const one = (index: number) =>
    client.run({
      context: input.context,
      childInput: { kind: "drawing", assetId: input.drawing.assetId },
      provider: adapter.provider,
      model: adapter.model,
      path: adapter.path,
      body: {},
      form: adapter.buildForm(input.drawing, input.style),
      readOutput: async (response) => {
        const output = await adapter.readOutput(response);
        if (output.kind === "image") sizes[index] = imageSizeBucket(output.bytes.byteLength);
        return output;
      },
    });

  const settled = await Promise.allSettled(Array.from({ length: count }, (_, index) => one(index)));
  const versions: PolishedVersion[] = [];
  let failed = 0;
  let withheld = 0;
  let refused: AiRefusalReason | null = null;
  for (const result of settled) {
    if (result.status === "fulfilled") {
      const out = result.value;
      if (isImage(out)) {
        versions.push({
          image: { bytes: out.content.bytes, contentType: out.content.contentType as MagicPolishImageType },
          label: out.label,
          provenance: out.provenance,
          ...(out.imageNote === undefined ? {} : { imageNote: out.imageNote }),
        });
      } else {
        withheld += 1;
      }
      continue;
    }
    const error: unknown = result.reason;
    if (error instanceof AiRefusedError) refused ??= error.reason;
    else if (error instanceof AiProviderError) failed += 1;
    else if (error instanceof AiOutputBlockedError || error instanceof AiUseLogError) withheld += 1;
    else failed += 1;
  }
  const outputs = settled.flatMap((result, index): PolishOutputSize[] => {
    const size = sizes[index] ?? null;
    if (size === null) return [];
    return [{ size, outcome: result.status === "fulfilled" && isImage(result.value) ? "released" : "withheld" }];
  });
  return { versions, failed, withheld, refused, outputs };
}
