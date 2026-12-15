import { z } from "zod";

// The AI Gateway logs API (SS-168): delete one gateway's log entries created
// before a cutoff. `DELETE /accounts/{account}/ai-gateway/gateways/{gateway}/logs`
// with a `created_at lt <cutoff>` filter. The token needs Account → AI
// Gateway → Edit ("AI Gateway Write") on this account only.
//
// Nothing here reads a log entry: the request names only the filter, and the
// response is checked for `success` alone (the API returns no entries, and
// payload logging is off anyway, docs/ai-gateway.md). Errors carry the HTTP
// status, never the response body or the token.

const apiBase = "https://api.cloudflare.com/client/v4";

/**
 * Most entries one call deletes: the API's maximum, and the gateway's own
 * cap on stored entries (10,000), so one call always covers every entry
 * older than the cutoff.
 */
export const aiGatewayLogDeleteLimit = 10_000;

// Cloudflare's gateway ID rule (letters, digits, `_`, single hyphens), and
// a 32-hex account ID, so neither can change the request path.
const gatewayIdSchema = z.string().min(1).max(64).regex(/^[a-z0-9_]+(?:-[a-z0-9_]+)*$/);
const accountIdSchema = z.string().regex(/^[0-9a-f]{32}$/);

export interface AiGatewayLogsConfig {
  readonly accountId: string;
  readonly gatewayId: string;
  readonly apiToken: string;
}

/** The job isn't configured: a secret or var is missing or malformed. Names the missing setting, never its value. */
export class AiGatewayLogsNotConfiguredError extends Error {
  override name = "AiGatewayLogsNotConfiguredError";
  constructor(readonly missing: readonly string[]) {
    super(`AI Gateway log deletion is not configured: ${missing.join(", ")}`);
  }
}

/** The logs API refused or failed the deletion. Carries the HTTP status only. */
export class AiGatewayLogsDeleteError extends Error {
  override name = "AiGatewayLogsDeleteError";
  constructor(readonly status: number) {
    super(`AI Gateway log deletion failed (HTTP ${status})`);
  }
}

/** Reads the config from the Worker's vars and secrets, or throws naming what is missing. */
export function aiGatewayLogsConfig(env: { readonly CF_ACCOUNT_ID?: string; readonly AI_GATEWAY_ID?: string; readonly AI_GATEWAY_LOGS_TOKEN?: string }): AiGatewayLogsConfig {
  const missing: string[] = [];
  const accountId = accountIdSchema.safeParse(env.CF_ACCOUNT_ID);
  const gatewayId = gatewayIdSchema.safeParse(env.AI_GATEWAY_ID);
  const apiToken = env.AI_GATEWAY_LOGS_TOKEN?.trim() ?? "";
  if (!accountId.success) missing.push("CF_ACCOUNT_ID");
  if (!gatewayId.success) missing.push("AI_GATEWAY_ID");
  if (apiToken.length === 0) missing.push("AI_GATEWAY_LOGS_TOKEN");
  if (!accountId.success || !gatewayId.success || missing.length > 0) throw new AiGatewayLogsNotConfiguredError(missing);
  return { accountId: accountId.data, gatewayId: gatewayId.data, apiToken };
}

/** The request URL: the gateway's logs, filtered to entries created before `cutoff`. */
export function aiGatewayLogsDeleteUrl(config: Pick<AiGatewayLogsConfig, "accountId" | "gatewayId">, cutoff: Date): string {
  const url = new URL(`${apiBase}/accounts/${config.accountId}/ai-gateway/gateways/${config.gatewayId}/logs`);
  url.searchParams.set("filters[0][key]", "created_at");
  url.searchParams.set("filters[0][operator]", "lt");
  url.searchParams.set("filters[0][value][0]", cutoff.toISOString());
  url.searchParams.set("limit", String(aiGatewayLogDeleteLimit));
  return url.toString();
}

const deleteResponseSchema = z.object({ success: z.literal(true) });

/** Deletes the gateway's entries created before `cutoff`. Throws `AiGatewayLogsDeleteError` unless the API reports success. */
export async function deleteAiGatewayLogsBefore(config: AiGatewayLogsConfig, cutoff: Date, fetchFn: typeof fetch): Promise<void> {
  const response = await fetchFn(aiGatewayLogsDeleteUrl(config, cutoff), {
    method: "DELETE",
    headers: { Authorization: `Bearer ${config.apiToken}` },
  });
  if (!response.ok) throw new AiGatewayLogsDeleteError(response.status);
  let body: unknown;
  try {
    body = await response.json();
  } catch {
    throw new AiGatewayLogsDeleteError(response.status);
  }
  if (!deleteResponseSchema.safeParse(body).success) throw new AiGatewayLogsDeleteError(response.status);
}
