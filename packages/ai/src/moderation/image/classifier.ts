import { errorName, type Logger } from "@storybook-studio/observability";
import type { AiGatewayConfig } from "../../config";
import { buildGatewayRequest, isSafeProviderPath } from "../../gateway";
import { isProviderAllowed, vendorTerms, type AiProviderId, type VendorTerms } from "../../providers";
import { azureContentSafetyPath, azureContentSafetyQuery, buildAzureImageBody, readAzureImageVerdict } from "./azure";
import { imageModerationCategories, imageModerationNotes, type ImageClassifierVerdict, type ImageToModerate } from "./categories";
import { moderationSeverities } from "../categories";

// The image classifier behind AI Gateway (SS-107). Built only for a provider
// that is on the environment's allowlist (`AI_ENABLED_PROVIDERS`) AND
// recorded with signed terms in `vendorTerms`: the same two gates as every
// AI provider. Azure AI Content Safety is neither today (its data agreement,
// use with children and the signed entry are still open), so
// `createGatewayImageClassifier` returns null and nothing is sent anywhere.
//
// The call carries the image bytes only: the gateway metadata is the purpose
// (`image_moderation`), payload logging is off and the cache is skipped
// (gateway.ts), so the gateway keeps no image. No family, child, book or
// page ID leaves the Worker. A failing call throws; the moderator then says
// `unavailable`, never `passed`.

export interface ImageClassifier {
  classify(image: ImageToModerate): Promise<ImageClassifierVerdict>;
}

export interface GatewayImageClassifierDeps {
  /** From `readAiGatewayConfig(env)`. Null: no classifier. */
  readonly config: AiGatewayConfig | null;
  /** The provider. Default: Azure AI Content Safety, the user's choice (SS-107). */
  readonly provider?: string;
  readonly fetch?: typeof fetch;
  readonly timeoutMs?: number;
  readonly logger?: Logger;
  /** For tests only; production always uses the committed registry. */
  readonly registry?: Readonly<Record<AiProviderId, VendorTerms>>;
}

export class ImageClassifierError extends Error {
  override readonly name = "ImageClassifierError";
  constructor(readonly status: number | null) {
    super(status === null ? "Image moderation call failed" : `Image moderation returned ${status}`);
  }
}

export const defaultImageModerationProvider: AiProviderId = "azure-content-safety";

function isVerdict(value: unknown): value is ImageClassifierVerdict {
  if (typeof value !== "object" || value === null) return false;
  const v = value as Record<string, unknown>;
  if (v.flagged === false) return v.note === undefined || (imageModerationNotes as readonly unknown[]).includes(v.note);
  return (
    v.flagged === true &&
    (imageModerationCategories as readonly unknown[]).includes(v.category) &&
    (moderationSeverities as readonly unknown[]).includes(v.severity)
  );
}

/**
 * The image classifier, or null when the gateway isn't configured or the
 * provider isn't enabled with signed terms (today: always null). Adding or
 * enabling one is a vendor decision: terms check first (Legal Workplan §2.4,
 * §2.8; the `safety_moderation` disclosure in packages/policy).
 */
export function createGatewayImageClassifier(deps: GatewayImageClassifierDeps): ImageClassifier | null {
  const config = deps.config;
  if (config === null) return null;
  const provider = deps.provider ?? defaultImageModerationProvider;
  if (!isProviderAllowed(provider, config, deps.registry ?? vendorTerms)) return null;
  if (provider !== "azure-content-safety" || !isSafeProviderPath(azureContentSafetyPath)) return null;
  const doFetch = deps.fetch ?? fetch;
  const timeoutMs = deps.timeoutMs ?? 10_000;

  return {
    async classify(image) {
      const gateway = buildGatewayRequest(config, provider, azureContentSafetyPath, "image_moderation", azureContentSafetyQuery);
      let response: Response;
      try {
        response = await doFetch(gateway.url, {
          method: "POST",
          headers: gateway.headers,
          body: JSON.stringify(buildAzureImageBody(image.bytes)),
          signal: AbortSignal.timeout(timeoutMs),
        });
      } catch (error) {
        deps.logger?.log("error", "image_moderation.classifier_failed", { provider, error: errorName(error) });
        throw new ImageClassifierError(null);
      }
      if (!response.ok) {
        deps.logger?.log("error", "image_moderation.classifier_failed", { provider, status: response.status });
        throw new ImageClassifierError(response.status);
      }
      let verdict: unknown;
      try {
        verdict = await readAzureImageVerdict(response);
      } catch (error) {
        deps.logger?.log("error", "image_moderation.classifier_failed", { provider, error: errorName(error) });
        throw new ImageClassifierError(null);
      }
      if (!isVerdict(verdict)) throw new ImageClassifierError(null);
      return verdict;
    },
  };
}
