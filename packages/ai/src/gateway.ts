import type { AiGatewayConfig } from "./config";
import type { AiFeature } from "./features";
import { vendorTerms, type AiProviderId } from "./providers";

// How a call is addressed to AI Gateway (SS-34). The only place in the repo
// that knows the gateway's hostname; a test fails if any other source file
// names it or a provider's API host.
//
// Log hygiene (Interim legal positions, SS-115): payload logging is OFF on
// every request, so the gateway keeps metadata only (model, provider, status,
// tokens, duration), and the gateways keep at most 10,000 entries, oldest
// deleted first. Caching is off on the gateways and skipped per request, so
// no child content is ever stored there. The only custom metadata is the
// feature name: no family, child, book or page IDs, and never content.

export const gatewayOrigin = "https://gateway.ai.cloudflare.com";

export interface GatewayRequest {
  readonly url: string;
  readonly headers: Readonly<Record<string, string>>;
}

/** The request path must be a provider API path, never a full URL or a path that climbs out. */
const providerPathPattern = /^[a-z0-9][a-z0-9._~\-/:]*$/i;

export function isSafeProviderPath(path: string): boolean {
  return providerPathPattern.test(path) && !path.includes("..") && !path.includes("//");
}

/** Headers a provider entry may never set: ours, and anything that carries a credential. */
function isReservedHeader(name: string): boolean {
  const lower = name.toLowerCase();
  return lower.startsWith("cf-aig-") || lower === "content-type" || lower === "authorization" || lower.includes("key") || lower.includes("token");
}

export function buildGatewayRequest(
  config: AiGatewayConfig,
  provider: AiProviderId,
  path: string,
  feature: AiFeature,
): GatewayRequest {
  if (!isSafeProviderPath(path)) throw new TypeError("unsafe provider path");
  const { gatewaySegment: segment, requestHeaders } = vendorTerms[provider];
  const url = `${gatewayOrigin}/v1/${config.accountId}/${config.gatewayId}/${segment}/${path}`;
  const providerHeaders = Object.fromEntries(
    Object.entries(requestHeaders).filter(([name]) => !isReservedHeader(name)),
  );
  return {
    url,
    headers: {
      ...providerHeaders,
      "content-type": "application/json",
      // Authenticated gateway: only our Workers hold this token.
      "cf-aig-authorization": `Bearer ${config.token}`,
      // Metadata only in the gateway's logs; never prompts or outputs.
      "cf-aig-collect-log-payload": "false",
      // Never serve or store child content from the gateway cache.
      "cf-aig-skip-cache": "true",
      "cf-aig-metadata": JSON.stringify({ feature }),
    },
  };
}
