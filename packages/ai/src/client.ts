import { createLogger, errorName, type Logger } from "@storybook-studio/observability";
import { z } from "zod";
import type { AiGatewayConfig } from "./config";
import { AiOutputBlockedError, AiProviderError, AiRefusedError, AiUseLogError } from "./errors";
import { aiFeatures, aiFeatureSpecs, aiLevelAllows } from "./features";
import { buildGatewayRequest, isSafeProviderPath } from "./gateway";
import type {
  AiAccessCheck,
  AiCallContext,
  AiModerator,
  AiOutputContent,
  AiRateLimiter,
  AiUseRecorder,
} from "./hooks";
import { aiOutputLabel, type AiOutputLabel, type AiProvenance } from "./labels";
import { isProviderEnabled, vendorTerms, type AiProviderId, type VendorTerms } from "./providers";
import { withinRateLimits } from "./rateLimits";

// The one AI client (SS-34). Every AI call in the product goes through
// `AiClient.run`, on the server, and through AI Gateway. In order:
//
//   1. validate the request: a known feature, the child's own input, a
//      provider path (never a URL);
//   2. refuse if this Worker has no gateway config (local, or secrets unset);
//   3. refuse a provider that isn't on the allowlist with signed terms;
//   4. the access check (SS-82: consent and the child's AI level from D1),
//      then the AI level against the feature, here as well;
//   5. per-child and per-family rate limits;
//   6. call the gateway (payload logging off, cache skipped);
//   7. moderate the output; any failure blocks it (fail closed);
//   8. write the per-book AI-use log (feature, page, model, time); if that
//      fails, the output is withheld;
//   9. return the output with its label and provenance.
//
// Nothing here logs content, prompts, outputs or IDs: only the feature,
// provider, model, refusal reason or block category, and error class names.

const opaqueId = z.string().min(1).max(64).regex(/^[A-Za-z0-9_-]+$/);

/** The child's own input every AI call starts from (CLAUDE.md: no "generate a book from a prompt"). */
export const childInputSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("text"), text: z.string().max(5000).refine((t) => t.trim().length > 0) }).strict(),
  z.object({ kind: z.literal("drawing"), assetId: opaqueId }).strict(),
]);
export type ChildInput = z.infer<typeof childInputSchema>;

const requestSchema = z
  .object({
    context: z
      .object({
        feature: z.enum(aiFeatures),
        familyId: opaqueId,
        childProfileId: opaqueId.nullable(),
        bookId: opaqueId,
        pageId: opaqueId,
      })
      .strict(),
    childInput: childInputSchema,
    provider: z.string().min(1).max(64),
    model: z.string().min(1).max(128).regex(/^[A-Za-z0-9._:@/-]+$/),
    path: z.string().min(1).max(256).refine(isSafeProviderPath),
    body: z.record(z.string(), z.unknown()),
  })
  .strict();

export interface AiRunRequest {
  readonly context: AiCallContext;
  /** The child's drawing or words the call works from. Required. */
  readonly childInput: ChildInput;
  readonly provider: string;
  readonly model: string;
  /** The provider API path under the gateway, e.g. "v1/messages". */
  readonly path: string;
  /** The provider request body, built by the feature from `childInput`. */
  readonly body: Readonly<Record<string, unknown>>;
  /** Reads the provider's response into content. Supplied by the feature's adapter. */
  readonly readOutput: (response: Response) => Promise<AiOutputContent>;
}

export interface LabeledAiOutput {
  readonly content: AiOutputContent;
  readonly label: AiOutputLabel;
  readonly provenance: AiProvenance;
}

export interface AiClientDeps {
  /** From `readAiGatewayConfig(env)`; null refuses every call. */
  readonly config: AiGatewayConfig | null;
  readonly accessCheck: AiAccessCheck;
  /** Per-family and per-child limits; null refuses every call. */
  readonly rateLimiter: AiRateLimiter | null;
  readonly moderator: AiModerator;
  readonly useRecorder: AiUseRecorder;
  readonly fetch?: typeof fetch;
  readonly now?: () => Date;
  readonly logger?: Logger;
  readonly timeoutMs?: number;
  /** For tests only; production always uses the committed registry. */
  readonly registry?: Readonly<Record<AiProviderId, VendorTerms>>;
}

export interface AiClient {
  run(request: AiRunRequest): Promise<LabeledAiOutput>;
}

export function createAiClient(deps: AiClientDeps): AiClient {
  const log = deps.logger ?? createLogger(console, { component: "ai" });
  const doFetch = deps.fetch ?? fetch;
  const now = deps.now ?? (() => new Date());
  const timeoutMs = deps.timeoutMs ?? 30_000;
  const registry = deps.registry ?? vendorTerms;

  function refuse(feature: string, reason: AiRefusedError["reason"]): never {
    log.log("warn", "ai.call.refused", { feature, reason });
    throw new AiRefusedError(reason);
  }

  function block(feature: string, category: string): never {
    log.log("warn", "ai.call.blocked", { feature, category });
    throw new AiOutputBlockedError(category);
  }

  return {
    async run(request) {
      const { readOutput, ...fields } = request;
      const parsed = requestSchema.safeParse(fields);
      if (!parsed.success || typeof readOutput !== "function") refuse("unknown", "invalid_request");
      const { context, provider, model, path, body } = parsed.data;
      const feature = context.feature;

      const config = deps.config;
      if (config === null) refuse(feature, "not_configured");
      if (!isProviderEnabled(provider, config.enabledProviders, registry)) refuse(feature, "provider_not_enabled");
      const providerId = provider as AiProviderId;

      let access;
      try {
        access = await deps.accessCheck.authorize(context);
      } catch (error) {
        log.log("error", "ai.access_check.failed", { feature, error: errorName(error) });
        refuse(feature, "access_denied");
      }
      if (!access.allowed) refuse(feature, "access_denied");
      if (!aiLevelAllows(access.aiLevel, feature)) refuse(feature, "ai_level_too_low");

      if (deps.rateLimiter === null) refuse(feature, "not_configured");
      if (!(await withinRateLimits(deps.rateLimiter, feature, context))) {
        refuse(feature, "rate_limited");
      }

      const gateway = buildGatewayRequest(config, providerId, path, feature);
      let content: AiOutputContent;
      try {
        const response = await doFetch(gateway.url, {
          method: "POST",
          headers: gateway.headers,
          body: JSON.stringify(body),
          signal: AbortSignal.timeout(timeoutMs),
        });
        if (!response.ok) {
          log.log("error", "ai.call.failed", { feature, provider: providerId, status: response.status });
          throw new AiProviderError(response.status);
        }
        content = await readOutput(response);
      } catch (error) {
        if (error instanceof AiProviderError) throw error;
        log.log("error", "ai.call.failed", { feature, provider: providerId, error: errorName(error) });
        throw new AiProviderError(null);
      }

      if (content.kind !== aiFeatureSpecs[feature].outputKind) block(feature, "unexpected_output_kind");

      let verdict;
      try {
        verdict = await deps.moderator.moderate(content, context);
      } catch (error) {
        log.log("error", "ai.moderation.failed", { feature, error: errorName(error) });
        block(feature, "moderation_unavailable");
      }
      if (verdict.decision !== "allow") block(feature, verdict.category);

      const at = now();
      try {
        await deps.useRecorder.record({
          feature,
          familyId: context.familyId,
          childProfileId: context.childProfileId,
          bookId: context.bookId,
          pageId: context.pageId,
          provider: providerId,
          model,
          at,
        });
      } catch (error) {
        log.log("error", "ai.use_log.failed", { feature, error: errorName(error) });
        throw new AiUseLogError();
      }

      log.log("info", "ai.call.completed", { feature, provider: providerId, model });
      return {
        content,
        label: aiOutputLabel(feature),
        provenance: { feature, provider: providerId, model, generatedAt: at.toISOString() },
      };
    },
  };
}
