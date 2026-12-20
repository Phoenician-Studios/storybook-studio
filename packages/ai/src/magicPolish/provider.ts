import type { AiOutputContent } from "../hooks";
import type { AiProviderId } from "../providers";
import type { MagicPolishImageType } from "./image";
import type { MagicPolishStyle } from "./styles";

// The one seam between the Magic Polish pipeline and an image model (SS-83).
// SS-59 chooses the launch vendor; it gets its own adapter implementing this,
// and the pipeline, the job, moderation, storage and the picker don't change.

/** The child's drawing, the only input. */
export interface MagicPolishDrawing {
  readonly assetId: string;
  readonly bytes: Uint8Array;
  readonly contentType: MagicPolishImageType;
}

/**
 * A multipart request body: the drawing as the one file, plus plain text
 * fields. The client builds the FormData itself from this, after checking it
 * (`isOwnForm`), so nothing else can be sent.
 */
export interface MagicPolishForm {
  readonly fields: Readonly<Record<string, string>>;
  readonly image: { readonly bytes: Uint8Array; readonly contentType: MagicPolishImageType };
}

export interface MagicPolishImageProvider {
  readonly provider: AiProviderId;
  readonly model: string;
  /** The provider API path under the gateway. */
  readonly path: string;
  /** The request for one polished version of `drawing` at `style`. */
  buildForm(drawing: MagicPolishDrawing, style: MagicPolishStyle): MagicPolishForm;
  /** True only for a form `buildForm` could have built (fixed fields, our prompt). The client refuses anything else. */
  isOwnForm(form: MagicPolishForm, model: string): boolean;
  /** Reads one image from the response, or throws. */
  readOutput(response: Response): Promise<AiOutputContent>;
}
