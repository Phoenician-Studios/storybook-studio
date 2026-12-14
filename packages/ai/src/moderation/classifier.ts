import { errorName, type Logger } from "@storybook-studio/observability";
import type { AiGatewayConfig } from "../config";
import { buildGatewayRequest, isSafeProviderPath } from "../gateway";
import type { AiCallContext } from "../hooks";
import { isProviderEnabled, vendorTerms, type AiProviderId, type VendorTerms } from "../providers";
import { moderationSeverities, textModerationCategories, type ModerationSeverity, type TextModerationCategory } from "./categories";

// The optional model-based classifier step (SS-159). It runs after the local
// checks pass, through AI Gateway like every other AI call, and only for a
// provider that is on the environment's allowlist with signed terms
// (SS-116). No provider is signed, so `createGatewayTextClassifier` returns
// null today and the text moderator uses the local checks alone.
//
// A classifier that is wired but fails (network, timeout, an answer it can't
// read) makes the moderator throw, and the client withholds the output.

export type ClassifierVerdict =
  | { readonly flagged: false }
  | { readonly flagged: true; readonly category: TextModerationCategory; readonly severity: ModerationSeverity };

export interface TextClassifier {
  classify(text: string, context: AiCallContext): Promise<ClassifierVerdict>;
}

export interface GatewayTextClassifierDeps {
  /** From `readAiGatewayConfig(env)`. Null: no classifier. */
  readonly config: AiGatewayConfig | null;
  readonly provider: string;
  readonly model: string;
  /** The provider API path under the gateway, e.g. "v1/moderations". */
  readonly path: string;
  /** Builds the provider's request body from the AI output text. */
  readonly buildBody: (text: string, model: string) => Readonly<Record<string, unknown>>;
  /** Reads the provider's answer. Anything it can't read must throw. */
  readonly readVerdict: (response: Response) => Promise<ClassifierVerdict>;
  readonly fetch?: typeof fetch;
  readonly timeoutMs?: number;
  readonly logger?: Logger;
  /** For tests only; production always uses the committed registry. */
  readonly registry?: Readonly<Record<AiProviderId, VendorTerms>>;
}

export class ClassifierError extends Error {
  override readonly name = "ClassifierError";
  constructor(readonly status: number | null) {
    super(status === null ? "Moderation classifier call failed" : `Moderation classifier returned ${status}`);
  }
}

function isVerdict(value: unknown): value is ClassifierVerdict {
  if (typeof value !== "object" || value === null) return false;
  const v = value as Record<string, unknown>;
  if (v.flagged === false) return true;
  return (
    v.flagged === true &&
    (textModerationCategories as readonly unknown[]).includes(v.category) &&
    (moderationSeverities as readonly unknown[]).includes(v.severity)
  );
}

/**
 * A classifier behind AI Gateway, or null when the gateway isn't configured
 * or the provider isn't enabled with signed terms. Adding one is a new AI
 * vendor use: terms check first (Legal Workplan §2.4, §2.8).
 */
export function createGatewayTextClassifier(deps: GatewayTextClassifierDeps): TextClassifier | null {
  const config = deps.config;
  if (config === null) return null;
  if (!isProviderEnabled(deps.provider, config.enabledProviders, deps.registry ?? vendorTerms)) return null;
  if (!isSafeProviderPath(deps.path)) return null;
  const provider = deps.provider as AiProviderId;
  const doFetch = deps.fetch ?? fetch;
  const timeoutMs = deps.timeoutMs ?? 10_000;

  return {
    async classify(text, context) {
      const gateway = buildGatewayRequest(config, provider, deps.path, context.feature);
      let response: Response;
      try {
        response = await doFetch(gateway.url, {
          method: "POST",
          headers: gateway.headers,
          body: JSON.stringify(deps.buildBody(text, deps.model)),
          signal: AbortSignal.timeout(timeoutMs),
        });
      } catch (error) {
        deps.logger?.log("error", "ai.moderation.classifier_failed", { feature: context.feature, provider, error: errorName(error) });
        throw new ClassifierError(null);
      }
      if (!response.ok) {
        deps.logger?.log("error", "ai.moderation.classifier_failed", { feature: context.feature, provider, status: response.status });
        throw new ClassifierError(response.status);
      }
      const verdict: unknown = await deps.readVerdict(response);
      if (!isVerdict(verdict)) throw new ClassifierError(null);
      return verdict;
    },
  };
}
