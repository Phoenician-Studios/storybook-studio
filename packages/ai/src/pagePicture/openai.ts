import { openAiMagicPolish, openAiMagicPolishPath } from "../magicPolish/openai";
import type { MagicPolishImageType } from "../magicPolish/image";
import type { MagicPolishForm } from "../magicPolish/provider";
import type { AiOutputContent } from "../hooks";
import type { AiProviderId } from "../providers";
import { pagePicturePrompt } from "./request";
import { isPagePictureSize } from "./size";

// Page pictures through OpenAI's image endpoints (SS-237), for the staging
// demo only, like Magic Polish (SS-83, SS-199): OpenAI is unsigned and
// production refuses it. SS-59 still chooses the launch model.
//
// Two shapes, checked against the official `openai` package, 7.82.1
// (`resources/images`) on 2026-12-26:
//   - the first picture of a book: `POST /v1/images/generations`, JSON;
//   - the next ones: `POST /v1/images/edits`, multipart, with a picture the
//     book already shows as `image`, so the character looks the same.
// One image a call, JPEG (SS-202: image moderation takes at most 4 MB), the
// standard filter, and no `user` or `safety_identifier`: nothing about the
// family goes to the vendor.

export const pagePictureProvider: AiProviderId = "openai";
export const pagePictureModel = "gpt-image-2.6-flare";
export const pagePictureGenerationsPath = "v1/images/generations";
export const pagePictureEditsPath = openAiMagicPolishPath;

/** A picture the book already shows, made by this same helper. */
export interface PagePictureReference {
  readonly bytes: Uint8Array;
  readonly contentType: MagicPolishImageType;
}

/** The parts of a client request that depend on the words, the size and the reference. */
export interface PagePictureCall {
  readonly path: string;
  readonly body: Readonly<Record<string, unknown>>;
  readonly form?: MagicPolishForm;
}

export function pagePictureCall(words: string, size: string, reference: PagePictureReference | null): PagePictureCall {
  const fields = {
    model: pagePictureModel,
    prompt: pagePicturePrompt(words, reference !== null),
    size,
    quality: "medium",
    output_format: "jpeg",
    moderation: "auto",
  } as const;
  if (reference === null) return { path: pagePictureGenerationsPath, body: { ...fields, n: 1, output_compression: 90 } };
  return {
    path: pagePictureEditsPath,
    body: {},
    form: { fields: { ...fields, n: "1", output_compression: "90" }, image: { bytes: reference.bytes, contentType: reference.contentType } },
  };
}

function sameFields(a: Readonly<Record<string, unknown>>, b: Readonly<Record<string, unknown>>): boolean {
  const names = Object.keys(a);
  return names.length === Object.keys(b).length && names.every((name) => Object.hasOwn(b, name) && a[name] === b[name]);
}

/**
 * True only for a call `pagePictureCall` builds from exactly these words: our
 * path, our model and settings, and our prompt around them. The client
 * refuses anything else, so no typed prompt can reach the image model.
 */
export function isOwnPagePictureCall(call: PagePictureCall & { readonly provider: string; readonly model: string }, words: string): boolean {
  if (call.provider !== pagePictureProvider || call.model !== pagePictureModel) return false;
  const sent = call.form === undefined ? call.body : call.form.fields;
  const size = sent.size;
  if (typeof size !== "string" || !isPagePictureSize(size)) return false;
  const own = pagePictureCall(words, size, call.form?.image ?? null);
  return call.path === own.path && sameFields(call.body, own.body) && (call.form === undefined || sameFields(call.form.fields, own.form?.fields ?? {}));
}

/** One base64 image, the same answer as an image edit. */
export const readPagePicture: (response: Response) => Promise<AiOutputContent> = openAiMagicPolish.readOutput;
