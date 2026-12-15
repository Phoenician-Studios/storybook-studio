import { daysToMs, retentionPeriods } from "@storybook-studio/policy";
import { recordRetentionMetric } from "@storybook-studio/observability";
import { AiGatewayLogsDeleteError, AiGatewayLogsNotConfiguredError, aiGatewayLogsConfig, deleteAiGatewayLogsBefore } from "../ai-gateway-logs";
import { errorName, type LogFields, type Logger } from "../log";
import type { CronEvent, Env } from "../runtime";

// The nightly deletion of AI Gateway request logs (SS-168). The gateway has
// no time-based retention setting, only a 10,000-entry cap, so each night
// this deletes the environment's gateway entries created more than
// `retentionPeriods.aiGatewayLogDays` (30) before the scheduled time, through
// the AI Gateway logs API (src/ai-gateway-logs.ts). Payload logging is off,
// so entries hold request details only; this job never reads one.
//
// It touches no family data and no D1, so it has no system actor or policy
// action (authz-exempt.json). Any failure (token, account or gateway ID
// missing, the API refusing or failing) is logged at error level with
// `alert: true`, recorded as a failed `ai-gateway-logs` retention metric and
// rethrown, so the scheduled run fails and Workers Issues reports it. The
// deletion is idempotent: tomorrow's run deletes anything left today.

/** The retention metric's rule name (packages/observability jobMetrics.ts). */
export const aiGatewayLogsRule = "ai-gateway-logs";

/** The rows of the published retention schedule (packages/policy) this job enforces. */
export const aiGatewayLogsEnforces: readonly string[] = ["ai_request_logs"];

/** Entries created before this are deleted: the scheduled time less the posted period. */
export function aiGatewayLogsCutoff(scheduledTime: number): Date {
  return new Date(scheduledTime - daysToMs(retentionPeriods.aiGatewayLogDays));
}

export async function handleAiGatewayLogsCron(event: CronEvent, env: Env, log: Logger, deps: { readonly fetch?: typeof fetch } = {}): Promise<void> {
  const cutoff = aiGatewayLogsCutoff(event.scheduledTime);
  try {
    const config = aiGatewayLogsConfig(env);
    await deleteAiGatewayLogsBefore(config, cutoff, deps.fetch ?? fetch);
    log.log("info", "retention.ai_gateway_logs.completed", { gateway: config.gatewayId, cutoff: cutoff.toISOString(), scheduledTime: new Date(event.scheduledTime).toISOString() });
    // The API doesn't say how many entries it deleted: the outcome is what counts.
    recordRetentionMetric(env.RETENTION_METRICS, env.APP_ENV, { rule: aiGatewayLogsRule, outcome: "completed", deleted: 0, warned: 0, held: 0, pending: 0 }, log);
  } catch (error) {
    // The class name, the HTTP status and which settings are missing (names only): never a message or a body.
    const fields: LogFields = {
      error: errorName(error),
      ...(error instanceof AiGatewayLogsDeleteError ? { status: error.status } : {}),
      ...(error instanceof AiGatewayLogsNotConfiguredError ? { missing: error.missing.join(",") } : {}),
      alert: true,
    };
    log.log("error", "retention.ai_gateway_logs.failed", fields);
    recordRetentionMetric(env.RETENTION_METRICS, env.APP_ENV, { rule: aiGatewayLogsRule, outcome: "failed", deleted: 0, warned: 0, held: 0, pending: 0 }, log);
    throw error;
  }
}
