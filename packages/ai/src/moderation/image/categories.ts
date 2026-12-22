import type { ModerationSeverity } from "../categories";

// What image moderation can find (SS-107). Each one is also a
// `moderationCategories` value in packages/db (a test keeps it so), so a flag
// on an image uses the same category names as a flag on text.

export const imageModerationCategories = ["sexual_content", "violence", "self_harm", "hate"] as const;
export type ImageModerationCategory = (typeof imageModerationCategories)[number];

/** Image types moderation accepts: the ones the app accepts from the browser (no SVG, no GIF). */
export const moderatedImageTypes = ["image/png", "image/jpeg", "image/webp"] as const;
export type ModeratedImageType = (typeof moderatedImageTypes)[number];

/**
 * Largest image sent for moderation, in bytes. Azure AI Content Safety takes
 * at most 4 MB per image; a larger one can't be checked, so it isn't passed.
 */
export const maxModeratedImageBytes = 4 * 1024 * 1024;

/** One image to check: its bytes and declared type. Never logged, never stored by moderation. */
export interface ImageToModerate {
  readonly bytes: Uint8Array;
  readonly contentType: string;
}

/**
 * What a passed image is noted for, so the parent is shown it before they
 * approve the book (SS-205). `fantasy_violence`: Violence at Azure's severity
 * 2 and nothing else above 0 (decision.ts). A category and its severity in
 * one fixed code, never anything about the picture. Each one is also an
 * `assetModerationNotes` value in packages/db (a test keeps it so).
 */
export const imageModerationNotes = ["fantasy_violence"] as const;
export type ImageModerationNote = (typeof imageModerationNotes)[number];

/** What the vendor's scores mean (decision.ts), read by the adapter. */
export type ImageClassifierVerdict =
  | { readonly flagged: false; readonly note?: ImageModerationNote }
  | { readonly flagged: true; readonly category: ImageModerationCategory; readonly severity: ModerationSeverity };

/**
 * The outcome of checking one image. Only `passed` lets an image that must
 * be checked be shown or printed.
 *
 * - `passed`: the vendor checked it and found nothing, or only what the
 *   decision table lets through with a `note` for the parent (SS-205).
 * - `flagged`: the vendor found something. The image is hidden and goes to
 *   the staff review queue (SS-110).
 * - `unavailable`: it couldn't be checked: moderation is switched off (no
 *   signed vendor, or the flag is off), the image is too big or not an image
 *   type we accept, or the call failed. Never a pass. `reason` is a fixed
 *   code, safe to log.
 */
export type ImageModerationResult =
  | { readonly outcome: "passed"; readonly note?: ImageModerationNote }
  | { readonly outcome: "flagged"; readonly category: ImageModerationCategory; readonly severity: ModerationSeverity }
  | { readonly outcome: "unavailable"; readonly reason: ImageUnavailableReason };

export const imageUnavailableReasons = [
  "not_configured",
  "switched_off",
  "unsupported_image",
  "image_too_large",
  "classifier_failed",
] as const;
export type ImageUnavailableReason = (typeof imageUnavailableReasons)[number];
