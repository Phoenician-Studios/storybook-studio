import type { AiClient } from "../client";
import type { AiCallContext } from "../hooks";
import { makeImages, type ImageCallsResult } from "../magicPolish/imageCalls";
import { shouldStandDown } from "../standDown";
import { pagePictureCall, pagePictureModel, pagePictureProvider, readPagePicture, type PagePictureReference } from "./openai";
import { maxPagePictureWordsLength, pagePictureWords, type PagePictureSource } from "./request";
import { pagePictureSize } from "./size";

// A picture for a story page (SS-237, owner decision 2026-12-26): from the
// page's own words, up to 2 storybook pictures to choose from. Each is one
// call through the one AI client, so every gate applies: AI level Full and
// consent, the flags, the rate limits, image moderation of the output, the
// AI-use log and the label. Nothing here stores a picture or chooses one.
//
// Before any call the words are checked on our side, like Story Coach
// (`shouldStandDown`): personal details or a possible sign of harm never go
// to a vendor, and the author only sees that it didn't work this time.

/** The most pictures one request makes. */
export const maxPagePictures = 2;

export interface PagePictureInput {
  /** Built from D1, never from client input or a queue message. */
  readonly context: AiCallContext;
  readonly source: PagePictureSource;
  /** The picture box of the page's layout, in inches. */
  readonly box: { readonly width: number; readonly height: number };
  /** A picture of this helper that another page of the book shows, so the characters match. */
  readonly reference: PagePictureReference | null;
  readonly count: number;
}

export type PagePictureResult =
  | ({ readonly kind: "made" } & ImageCallsResult)
  /** No call was made: no words on the page, too many to read, or words that don't go to a vendor. */
  | { readonly kind: "no_call"; readonly reason: "no_words" | "too_long" | "stood_down" };

export async function drawPagePictures(client: AiClient, input: PagePictureInput): Promise<PagePictureResult> {
  if (input.context.feature !== "page_picture") throw new TypeError("drawPagePictures is page pictures only");
  if (input.count > maxPagePictures) throw new RangeError(`count must be 1 to ${maxPagePictures}`);
  if (input.source.pageWords.trim() === "") return { kind: "no_call", reason: "no_words" };
  const words = pagePictureWords(input.source);
  if (words.length > maxPagePictureWordsLength) return { kind: "no_call", reason: "too_long" };
  if (shouldStandDown(words)) return { kind: "no_call", reason: "stood_down" };
  const result = await makeImages(
    client,
    {
      context: input.context,
      childInput: { kind: "text", text: words },
      provider: pagePictureProvider,
      model: pagePictureModel,
      ...pagePictureCall(words, pagePictureSize(input.box), input.reference),
      readOutput: readPagePicture,
    },
    input.count,
  );
  return { kind: "made", ...result };
}
