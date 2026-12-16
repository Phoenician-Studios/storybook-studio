import type { FamilyFlagContext } from "./context";
import type { FlagKey } from "./flags";
import type { FlagProvider } from "./provider";

// The Cloudflare Flagship adapter for FlagProvider (SS-169). Flagship is
// Cloudflare's own feature-flag service; a Worker evaluates it through a
// native binding (`"flagship": [{ "binding": "FLAGS", "app_id": ... }]` in
// wrangler.jsonc), with no API token and no outbound HTTP call from our code.
//
// What Flagship sees is the evaluation context below and nothing else:
//   - `targetingKey`: the family's opaque flag key, an HMAC-SHA-256 of the
//     family ID under FLAG_CONTEXT_SECRET (./context.ts). Percentage rollouts
//     bucket on `targetingKey` by default, so a family stays in one cohort.
//   - `environment`: the APP_ENV name.
// No child, name, email, IP, user agent or raw ID, ever. The binding has no
// event or telemetry API, and we use no OpenFeature hooks, so nothing else is
// sent.
//
// The binding is typed structurally (the slice of Workers' `Flagship` type
// this adapter uses), so packages/flags needs no Flagship SDK package and the
// tests can pass an in-memory binding. Failing closed stays in the evaluator
// (./evaluate.ts): a throw, a non-boolean, or no answer within 500 ms is off.

/** The Flagship evaluation context we send. Exactly these two attributes. */
export interface FlagshipContext {
  readonly targetingKey: string;
  readonly environment: FamilyFlagContext["environment"];
}

/** The part of the Workers `Flagship` binding this adapter calls. */
export interface FlagshipBinding {
  getBooleanValue(flagKey: string, defaultValue: boolean, context?: FlagshipContext): Promise<boolean>;
}

/** The only context Flagship is given for a family. */
export function flagshipContext(context: FamilyFlagContext): FlagshipContext {
  return { targetingKey: context.key, environment: context.environment };
}

export function isFlagshipBinding(value: unknown): value is FlagshipBinding {
  return typeof value === "object" && value !== null && typeof (value as { getBooleanValue?: unknown }).getBooleanValue === "function";
}

/** A FlagProvider over a Flagship binding. Create it once per isolate. */
export function createFlagshipProvider(binding: FlagshipBinding): FlagProvider {
  return {
    boolVariation(flag: FlagKey, context: FamilyFlagContext, fallback: false): Promise<boolean> {
      return binding.getBooleanValue(flag, fallback, flagshipContext(context));
    },
  };
}

/** The Worker env field that holds the Flagship binding. */
export interface FlagshipEnv {
  readonly FLAGS?: unknown;
}

const providers = new WeakMap<object, FlagProvider>();

/**
 * The Flagship provider for this Worker's `FLAGS` binding, or null when the
 * Worker has none (or it isn't a Flagship binding): then every flag is off.
 * Cached per binding object, so one isolate builds one provider.
 */
export function flagshipProviderFromEnv(env: FlagshipEnv): FlagProvider | null {
  const binding = env.FLAGS;
  if (!isFlagshipBinding(binding)) return null;
  const cached = providers.get(binding);
  if (cached !== undefined) return cached;
  const provider = createFlagshipProvider(binding);
  providers.set(binding, provider);
  return provider;
}
