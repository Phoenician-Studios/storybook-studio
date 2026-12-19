import { errorName, type Logger } from "@storybook-studio/observability";
import type { AiGatewayConfig } from "../config";
import { buildGatewayRequest, isSafeProviderPath } from "../gateway";
import { isProviderEnabled, vendorTerms, type AiProviderId, type VendorTerms } from "../providers";
import { azureSpeechModel, azureSpeechPath, azureSpeechQuery, isRealTimeSpeechPath, isRealTimeSpeechQuery, readAzureTranscript, type AzureTranscript } from "./azure";

// The speech-to-text call behind AI Gateway (SS-72). Built only for a
// provider on the environment's allowlist (`AI_ENABLED_PROVIDERS`) AND
// recorded with signed terms in `vendorTerms`: the same two gates as every
// AI provider. Azure AI Speech is neither today (its data agreement, use
// with children and the signed entry are still open), so
// `createGatewaySpeechTranscriber` returns null and no audio goes anywhere.
//
// The call carries the WAV clip only: the gateway metadata is the purpose
// (`voice_to_text`), payload logging is off and the cache is skipped
// (gateway.ts), so the gateway keeps no audio or words. No family, child,
// book or page ID leaves the Worker. Only the real-time path is ever called
// (azure.ts). A failing call throws.

export interface SpeechTranscriber {
  /** The provider and model, for the per-book AI-use log. */
  readonly provider: AiProviderId;
  readonly model: string;
  transcribe(wav: Uint8Array<ArrayBuffer>): Promise<AzureTranscript>;
}

export interface GatewaySpeechTranscriberDeps {
  /** From `readAiGatewayConfig(env)`. Null: no transcriber. */
  readonly config: AiGatewayConfig | null;
  /** The provider. Default: Azure AI Speech, the user's choice (SS-72). */
  readonly provider?: string;
  readonly fetch?: typeof fetch;
  readonly timeoutMs?: number;
  readonly logger?: Logger;
  /** For tests only; production always uses the committed registry. */
  readonly registry?: Readonly<Record<AiProviderId, VendorTerms>>;
  /** For tests only: the path and query to call. Anything but the real-time ones gives null. */
  readonly path?: string;
  readonly query?: Readonly<Record<string, string>>;
}

export class SpeechTranscriberError extends Error {
  override readonly name = "SpeechTranscriberError";
  constructor(readonly status: number | null) {
    super(status === null ? "Speech recognition call failed" : `Speech recognition returned ${status}`);
  }
}

export const defaultSpeechProvider: AiProviderId = "azure-speech";

/**
 * The speech transcriber, or null when the gateway isn't configured, the
 * provider isn't enabled with signed terms (today: always null), or the
 * path isn't the real-time one. Adding or enabling a vendor is a vendor
 * decision: terms check first (Legal Workplan §2.4, §2.8).
 */
export function createGatewaySpeechTranscriber(deps: GatewaySpeechTranscriberDeps): SpeechTranscriber | null {
  const config = deps.config;
  if (config === null) return null;
  const provider = deps.provider ?? defaultSpeechProvider;
  if (provider !== "azure-speech") return null;
  if (!isProviderEnabled(provider, config.enabledProviders, deps.registry ?? vendorTerms)) return null;
  const path = deps.path ?? azureSpeechPath;
  const query = deps.query ?? azureSpeechQuery;
  if (!isRealTimeSpeechPath(path) || !isRealTimeSpeechQuery(query) || !isSafeProviderPath(path)) return null;
  const doFetch = deps.fetch ?? fetch;
  const timeoutMs = deps.timeoutMs ?? 15_000;

  return {
    provider,
    model: azureSpeechModel,
    async transcribe(wav) {
      const gateway = buildGatewayRequest(config, provider, path, "voice_to_text", query, "audio/wav; codecs=audio/pcm; samplerate=16000");
      let response: Response;
      try {
        response = await doFetch(gateway.url, {
          method: "POST",
          headers: { ...gateway.headers, accept: "application/json" },
          body: wav,
          signal: AbortSignal.timeout(timeoutMs),
        });
      } catch (error) {
        deps.logger?.log("error", "voice_to_text.transcriber_failed", { provider, error: errorName(error) });
        throw new SpeechTranscriberError(null);
      }
      if (!response.ok) {
        deps.logger?.log("error", "voice_to_text.transcriber_failed", { provider, status: response.status });
        throw new SpeechTranscriberError(response.status);
      }
      try {
        return await readAzureTranscript(response);
      } catch (error) {
        deps.logger?.log("error", "voice_to_text.transcriber_failed", { provider, error: errorName(error) });
        throw new SpeechTranscriberError(null);
      }
    },
  };
}
