import { createLogger, errorName, type Logger } from "@storybook-studio/observability";
import { z } from "zod";
import { createFamilyKeyer, flagContextSecretSchema, flagEnvironments } from "./context";
import { allFlagsOff, createFlagEvaluator, type FlagEvaluator } from "./evaluate";
import type { FlagProvider } from "./provider";

// Builds the Worker's flag evaluator from its environment (SS-36). Fails
// closed: without APP_ENV, the FLAG_CONTEXT_SECRET secret or a provider,
// every flag is off.
//
// The provider is passed in, not built here: Workers pass
// `flagshipProviderFromEnv(env)` (./flagship.ts), which is null until the
// Worker has a Flagship `FLAGS` binding (docs/feature-flags.md, "Status").
// Without one, every flag is off and with it every AI helper.

export interface FlagEnv {
  readonly APP_ENV?: unknown;
  readonly FLAG_CONTEXT_SECRET?: unknown;
}

const envSchema = z.object({
  APP_ENV: z.enum(flagEnvironments),
  FLAG_CONTEXT_SECRET: flagContextSecretSchema,
});

export async function createFlagEvaluatorFromEnv(
  env: FlagEnv,
  provider: FlagProvider | null,
  logger: Logger = createLogger(console, { component: "flags" }),
): Promise<FlagEvaluator> {
  if (provider === null) return allFlagsOff;
  const parsed = envSchema.safeParse({ APP_ENV: env.APP_ENV, FLAG_CONTEXT_SECRET: env.FLAG_CONTEXT_SECRET });
  if (!parsed.success) {
    logger.log("warn", "flags.not_configured");
    return allFlagsOff;
  }
  try {
    const familyKeyer = await createFamilyKeyer(parsed.data.FLAG_CONTEXT_SECRET);
    return createFlagEvaluator({ provider, familyKeyer, environment: parsed.data.APP_ENV, logger });
  } catch (error) {
    logger.log("warn", "flags.not_configured", { error: errorName(error) });
    return allFlagsOff;
  }
}
