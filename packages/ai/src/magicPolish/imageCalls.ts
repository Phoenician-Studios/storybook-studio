import { imageSizeBucket, type ImageSizeBucket } from "@storybook-studio/observability";
import type { AiClient, AiRunRequest, LabeledAiOutput } from "../client";
import { AiOutputBlockedError, AiProviderError, AiRefusedError, AiUseLogError, type AiRefusalReason } from "../errors";
import type { AiOutputLabel, AiProvenance } from "../labels";
import type { ImageModerationNote } from "../moderation/image/categories";
import type { MagicPolishImageType } from "./image";

// What the two image helpers share: Magic Polish (SS-83) and page pictures
// (SS-237) both ask for a few images at once, one client call each, and sort
// the answers the same way. Nothing here stores an image or chooses one.

export interface MadeImage {
  readonly image: { readonly bytes: Uint8Array; readonly contentType: MagicPolishImageType };
  readonly label: AiOutputLabel;
  readonly provenance: AiProvenance;
  /** What moderation noted for the parent on this image (SS-205). Store it with the version. */
  readonly imageNote?: ImageModerationNote;
}

/** One image the model returned: its size as a bucket only (SS-202), never the image or its exact size. */
export interface ImageOutputSize {
  readonly size: ImageSizeBucket;
  readonly outcome: "released" | "withheld";
}

export interface ImageCallsResult {
  /** Released versions: moderated, logged and labelled. */
  readonly versions: readonly MadeImage[];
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
  readonly outputs: readonly ImageOutputSize[];
}

function isImage(out: LabeledAiOutput): out is Extract<LabeledAiOutput, { outcome: "released" }> & { content: { kind: "image" } } {
  return out.outcome === "released" && out.content.kind === "image";
}

/** Run `request` `count` times (1 to 3), in parallel, one image each. */
export async function makeImages(client: AiClient, request: AiRunRequest, count: number): Promise<ImageCallsResult> {
  const wanted = Math.trunc(count);
  if (!(wanted >= 1 && wanted <= 3)) throw new RangeError("count must be 1 to 3");

  const sizes: (ImageSizeBucket | null)[] = Array.from({ length: wanted }, () => null);
  const one = (index: number) =>
    client.run({
      ...request,
      readOutput: async (response) => {
        const output = await request.readOutput(response);
        if (output.kind === "image") sizes[index] = imageSizeBucket(output.bytes.byteLength);
        return output;
      },
    });

  const settled = await Promise.allSettled(Array.from({ length: wanted }, (_, index) => one(index)));
  const versions: MadeImage[] = [];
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
  const outputs = settled.flatMap((result, index): ImageOutputSize[] => {
    const size = sizes[index] ?? null;
    if (size === null) return [];
    return [{ size, outcome: result.status === "fulfilled" && isImage(result.value) ? "released" : "withheld" }];
  });
  return { versions, failed, withheld, refused, outputs };
}
