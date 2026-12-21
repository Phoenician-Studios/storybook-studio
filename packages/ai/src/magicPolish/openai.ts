import type { AiOutputContent } from "../hooks";
import { isAcceptedImage, sniffImageType } from "./image";
import type { MagicPolishImageProvider, MagicPolishForm } from "./provider";
import { magicPolishPrompt, magicPolishPrompts, type MagicPolishStyle } from "./styles";

// Magic Polish through OpenAI's image edit endpoint (SS-83), for the staging
// demo only (owner decision 2026-12-20, SS-199: OpenAI is unsigned and on
// staging's AI_DEMO_PROVIDERS; production refuses it). SS-59 still chooses
// the launch model; a later vendor replaces this file, not the pipeline.
//
// Checked against OpenAI's published API definitions (the official `openai`
// package, 7.80.0, `resources/images`) on 2026-12-20:
//   - `POST /v1/images/edits`, multipart/form-data, with `image` (PNG, WebP
//     or JPEG) and `prompt` (at most 32,000 characters for GPT image models);
//   - `model`: `gpt-image-2.6-flare` "for quick iterations" or
//     `gpt-image-2.6-sunburst` "for fine detail"; the API says to name it;
//   - `n` 1 to 10; `size` `auto` or a standard size; `quality` `low`,
//     `medium`, `high` or `auto`; `output_format` `png`, `webp` or `jpeg`;
//     `output_compression` 0 to 100, for `webp` and `jpeg` (checked again
//     2026-12-21, SS-202); `moderation` `auto` (standard filtering) or `low`;
//   - `input_fidelity` is legacy: "Omit this parameter for GPT Image 2 and later";
//   - GPT image models "always return base64-encoded images": `data[].b64_json`.
//
// Each call asks for one image (n = 1), so the client moderates, logs and
// labels every version on its own. No `user` or `safety_identifier` is sent:
// nothing about the family or the child goes to the vendor. Only the child's
// drawing and our fixed prompt do.

/** The quick model: a child is waiting on the result. Swap for `gpt-image-2.6-sunburst` if the demo needs more detail. */
export const openAiMagicPolishModel = "gpt-image-2.6-flare";
export const openAiMagicPolishPath = "v1/images/edits";

/**
 * JPEG, not PNG (SS-202): image moderation takes at most 4 MB, and PNG
 * outputs came close to it (up to 3.45 MB in SS-58). The vendor's own JPEG is
 * what we moderate, store, show and print: never re-encode or shrink a copy
 * for moderation, or it would check other bytes than the ones shown.
 */
const outputFormat = "jpeg";
/** High enough for print (300 DPI), far smaller than PNG. */
const outputCompression = "90";

/** The fixed form fields, whatever the drawing. */
function fixedFields(style: MagicPolishStyle): Readonly<Record<string, string>> {
  return {
    model: openAiMagicPolishModel,
    prompt: magicPolishPrompt(style),
    n: "1",
    size: "auto",
    quality: "medium",
    output_format: outputFormat,
    output_compression: outputCompression,
    moderation: "auto",
  };
}

const allowedFieldNames: ReadonlySet<string> = new Set(Object.keys(fixedFields("close")));

/** True only for a form this adapter builds: our fields, our model, one of our prompts, one image. */
function isOpenAiForm(form: MagicPolishForm, model: string): boolean {
  const names = Object.keys(form.fields);
  if (names.length !== allowedFieldNames.size || names.some((n) => !allowedFieldNames.has(n))) return false;
  const f = form.fields;
  return (
    model === openAiMagicPolishModel &&
    f.model === openAiMagicPolishModel &&
    typeof f.prompt === "string" &&
    magicPolishPrompts.has(f.prompt) &&
    f.n === "1" &&
    f.size === "auto" &&
    f.quality === "medium" &&
    f.output_format === outputFormat &&
    f.output_compression === outputCompression &&
    f.moderation === "auto"
  );
}

function decodeBase64(text: string): Uint8Array | null {
  try {
    const binary = atob(text);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
    return bytes;
  } catch {
    return null;
  }
}

/** Unreadable output: the client treats it as a provider failure (retried by the queue), never as an image. */
export class MagicPolishOutputError extends Error {
  override readonly name = "MagicPolishOutputError";
}

/** Read the edit response: exactly one base64 image whose bytes are the type they say. */
async function readOpenAiOutput(response: Response): Promise<AiOutputContent> {
  const json: unknown = await response.json();
  if (typeof json !== "object" || json === null) throw new MagicPolishOutputError("not an object");
  const { data } = json as { data?: unknown };
  if (!Array.isArray(data) || data.length !== 1) throw new MagicPolishOutputError("expected one image");
  const item: unknown = data[0];
  const b64 = typeof item === "object" && item !== null ? (item as { b64_json?: unknown }).b64_json : undefined;
  if (typeof b64 !== "string" || b64.length === 0) throw new MagicPolishOutputError("no image");
  const bytes = decodeBase64(b64);
  if (bytes === null) throw new MagicPolishOutputError("bad base64");
  const contentType = sniffImageType(bytes);
  if (contentType === null || !isAcceptedImage(bytes, contentType)) throw new MagicPolishOutputError("not an accepted image");
  return { kind: "image", bytes, contentType };
}

export const openAiMagicPolish: MagicPolishImageProvider = {
  provider: "openai",
  model: openAiMagicPolishModel,
  path: openAiMagicPolishPath,
  buildForm: (drawing, style) => ({ fields: fixedFields(style), image: { bytes: drawing.bytes, contentType: drawing.contentType } }),
  isOwnForm: isOpenAiForm,
  readOutput: readOpenAiOutput,
};
