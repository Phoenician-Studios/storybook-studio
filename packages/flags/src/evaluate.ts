import { createLogger, errorName, type Logger } from "@storybook-studio/observability";
import { familyFlagContext, type FamilyKeyer, type FlagEnvironment } from "./context";
import { isFlagKey, safeFlagValue, type FlagKey } from "./flags";
import type { FlagProvider } from "./provider";

// Server-side flag evaluation (SS-36), failing closed. A flag is on only when
// the provider says exactly `true` in time. A missing provider or secret, an
// unknown flag, a bad family ID, an error, a non-boolean answer or a timeout
// all give the safe value, `false` (feature off, AI off).
//
// Logs carry the flag key and an error class name only: never the family ID
// or its flag key.

export interface FlagEvaluator {
  /** True only if `flag` is on for this family in this environment. */
  isEnabled(flag: FlagKey, familyId: string): Promise<boolean>;
}

export interface FlagEvaluatorDeps {
  /** Null (not configured) turns every flag off. */
  readonly provider: FlagProvider | null;
  /** From `createFamilyKeyer(FLAG_CONTEXT_SECRET)`; null turns every flag off. */
  readonly familyKeyer: FamilyKeyer | null;
  readonly environment: FlagEnvironment;
  /** Give up and use the safe value after this long. Default 500 ms. */
  readonly timeoutMs?: number;
  readonly logger?: Logger;
}

export const defaultFlagTimeoutMs = 500;

/** Every flag off. For a Worker with no flag configuration. */
export const allFlagsOff: FlagEvaluator = {
  isEnabled: async () => safeFlagValue,
};

class FlagTimeoutError extends Error {
  override readonly name = "FlagTimeoutError";
}

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new FlagTimeoutError("flag evaluation timed out")), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

export function createFlagEvaluator(deps: FlagEvaluatorDeps): FlagEvaluator {
  const log = deps.logger ?? createLogger(console, { component: "flags" });
  const timeoutMs = deps.timeoutMs ?? defaultFlagTimeoutMs;
  const { provider, familyKeyer, environment } = deps;

  return {
    async isEnabled(flag, familyId) {
      if (!isFlagKey(flag)) {
        log.log("warn", "flag.unknown");
        return safeFlagValue;
      }
      if (provider === null || familyKeyer === null) return safeFlagValue;
      try {
        const key = await familyKeyer(familyId);
        const value = await withTimeout(provider.boolVariation(flag, familyFlagContext(key, environment), safeFlagValue), timeoutMs);
        return value === true;
      } catch (error) {
        log.log("warn", "flag.evaluation_failed", { flag, error: errorName(error) });
        return safeFlagValue;
      }
    },
  };
}
