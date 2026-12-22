import type { FlagEvaluator, FlagKey } from "@storybook-studio/flags";
import { createLogger, errorName, type Logger } from "@storybook-studio/observability";
import {
  maxModeratedImageBytes,
  moderatedImageTypes,
  type ImageModerationResult,
  type ImageToModerate,
  type ModeratedImageType,
} from "./categories";
import type { ImageClassifier } from "./classifier";

// The image moderator (SS-107): one check for every image a person may see
// or that may be printed (uploads, drawings, AI images). In order:
//
//   1. a classifier must be wired: a provider on the allowlist with signed
//      terms (classifier.ts). None is today, so: `unavailable`;
//   2. the `image-moderation` flag must be on for the family. Off (or a flag
//      that can't be evaluated) is `unavailable`: moderation is switched off;
//   3. the image must be a PNG, JPEG or WebP whose bytes match its type, at
//      most 4 MB: else `unavailable`, never passed;
//   4. the vendor's verdict (decision.ts): `passed`, perhaps with a note for
//      the parent (SS-205), or `flagged`. A call that fails is
//      `unavailable`.
//
// It is a safety check, not an AI helper, so the child's AI level doesn't
// apply: an AI Off child's upload is checked like any other (the
// `safety_moderation` disclosure, integral, no toggle).
//
// Only `passed` ever lets an image through that must be checked. Logs carry
// the outcome, category, severity or reason code only: never the image, its
// size, an ID or the family's flag key.

export const imageModerationFlag: FlagKey = "image-moderation";

export interface ImageModeratorDeps {
  /** From `createGatewayImageClassifier`. Null (no signed vendor): every image is `unavailable`. */
  readonly classifier: ImageClassifier | null;
  /** Null (no flag configuration): every image is `unavailable`. */
  readonly flags: FlagEvaluator | null;
  readonly logger?: Logger;
}

/** Whose image it is, for the rollout flag only. Never sent to the vendor. */
export interface ImageModerationScope {
  readonly familyId: string;
}

export interface ImageModerator {
  check(image: ImageToModerate, scope: ImageModerationScope): Promise<ImageModerationResult>;
  /**
   * True when moderation is switched on for this family: a signed vendor is
   * wired and the `image-moderation` flag is on. Then the release gate needs
   * every picture in the book checked and passed (SS-107). Any failure: false.
   */
  enabledFor(scope: ImageModerationScope): Promise<boolean>;
}

/** The moderator when nothing is configured: nothing passes, and it is never on. */
export const unavailableImageModerator: ImageModerator = {
  check: async () => ({ outcome: "unavailable", reason: "not_configured" }),
  enabledFor: async () => false,
};

const signatures: Readonly<Record<ModeratedImageType, (b: Uint8Array) => boolean>> = {
  "image/png": (b) => b.length >= 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47 && b[4] === 0x0d && b[5] === 0x0a && b[6] === 0x1a && b[7] === 0x0a,
  "image/jpeg": (b) => b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff,
  "image/webp": (b) =>
    b.length >= 12 && b[0] === 0x52 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x46 && b[8] === 0x57 && b[9] === 0x45 && b[10] === 0x42 && b[11] === 0x50,
};

function isModeratedType(value: string): value is ModeratedImageType {
  return (moderatedImageTypes as readonly string[]).includes(value);
}

export function createImageModerator(deps: ImageModeratorDeps): ImageModerator {
  const log = deps.logger ?? createLogger(console, { component: "image-moderation" });

  function unavailable(reason: Extract<ImageModerationResult, { outcome: "unavailable" }>["reason"]): ImageModerationResult {
    log.log("warn", "image_moderation.unavailable", { reason });
    return { outcome: "unavailable", reason };
  }

  async function flagOn(scope: ImageModerationScope): Promise<boolean> {
    const flags = deps.flags;
    if (flags === null) return false;
    try {
      return (await flags.isEnabled(imageModerationFlag, scope.familyId)) === true;
    } catch (error) {
      log.log("error", "image_moderation.flag_failed", { error: errorName(error) });
      return false;
    }
  }

  return {
    async enabledFor(scope) {
      return deps.classifier !== null && (await flagOn(scope));
    },
    async check(image, scope) {
      const classifier = deps.classifier;
      if (classifier === null) return unavailable("not_configured");
      if (!(await flagOn(scope))) return unavailable("switched_off");

      const type = image.contentType.split(";")[0]?.trim().toLowerCase() ?? "";
      if (!isModeratedType(type) || !(image.bytes instanceof Uint8Array) || !signatures[type](image.bytes)) {
        return unavailable("unsupported_image");
      }
      if (image.bytes.byteLength > maxModeratedImageBytes) return unavailable("image_too_large");

      let verdict;
      try {
        verdict = await classifier.classify(image);
      } catch (error) {
        log.log("error", "image_moderation.failed", { error: errorName(error) });
        return unavailable("classifier_failed");
      }
      if (verdict.flagged) {
        log.log("warn", "image_moderation.flagged", { category: verdict.category, severity: verdict.severity });
        return { outcome: "flagged", category: verdict.category, severity: verdict.severity };
      }
      if (verdict.note !== undefined) {
        log.log("info", "image_moderation.noted", { note: verdict.note });
        return { outcome: "passed", note: verdict.note };
      }
      return { outcome: "passed" };
    },
  };
}
