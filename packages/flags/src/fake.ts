import type { FamilyFlagContext } from "./context";
import type { FlagKey } from "./flags";
import type { FlagProvider } from "./provider";

// An in-memory FlagProvider for tests and local development (SS-36). It
// makes no network calls. A flag is on for a context when its rule says so:
// `true` for everyone, or `{ families }` for a set of opaque family keys (a
// cohort), and only in the environments the rule lists (all by default).
// Anything not set is off.

export type FakeFlagRule =
  | boolean
  | {
      readonly on: boolean;
      /** Opaque family keys (from the keyer) that get the flag; others don't. Omit for everyone. */
      readonly families?: readonly string[];
      /** Environments where the rule applies. Omit for all. */
      readonly environments?: readonly FamilyFlagContext["environment"][];
    };

export interface InMemoryFlagProvider extends FlagProvider {
  set(flag: FlagKey, rule: FakeFlagRule): void;
  /** Every context the provider was asked about, to check what was sent. */
  readonly seen: readonly { readonly flag: FlagKey; readonly context: FamilyFlagContext }[];
}

export function createInMemoryFlagProvider(initial: Partial<Record<FlagKey, FakeFlagRule>> = {}): InMemoryFlagProvider {
  const rules = new Map<FlagKey, FakeFlagRule>(Object.entries(initial) as [FlagKey, FakeFlagRule][]);
  const seen: { flag: FlagKey; context: FamilyFlagContext }[] = [];
  return {
    seen,
    set(flag, rule) {
      rules.set(flag, rule);
    },
    async boolVariation(flag, context, fallback) {
      seen.push({ flag, context });
      const rule = rules.get(flag);
      if (rule === undefined) return fallback;
      if (typeof rule === "boolean") return rule;
      if (rule.environments !== undefined && !rule.environments.includes(context.environment)) return fallback;
      if (rule.families !== undefined && !rule.families.includes(context.key)) return fallback;
      return rule.on;
    },
  };
}
