import { createFlagEvaluatorFromEnv, flagshipProviderFromEnv, type FlagEvaluator } from "@storybook-studio/flags";
import type { Logger } from "@storybook-studio/observability";
import type { Env } from "./runtime";

// Feature flags for the jobs Worker (SS-169), the same way the web app reads
// them (apps/web/lib/ai/server.ts): the Cloudflare Flagship `FLAGS` binding,
// keyed by the opaque family key under FLAG_CONTEXT_SECRET, failing closed.
// Without the binding, the secret or a known APP_ENV, every flag is off.
//
// No job reads a flag yet. The AI jobs that will (SS-116 onwards) get their
// evaluator here, never from the binding directly.

export function flagsFor(env: Env, logger?: Logger): Promise<FlagEvaluator> {
  const flagEnv = { APP_ENV: env.APP_ENV, FLAG_CONTEXT_SECRET: env.FLAG_CONTEXT_SECRET, FLAGS: env.FLAGS };
  return createFlagEvaluatorFromEnv(flagEnv, flagshipProviderFromEnv(flagEnv), logger);
}
