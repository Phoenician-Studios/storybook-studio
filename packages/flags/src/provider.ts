import type { FamilyFlagContext } from "./context";
import type { FlagKey } from "./flags";

// The seam between the product and the flag vendor (SS-36). The product only
// ever talks to a FlagProvider; Cloudflare Flagship sits behind one
// (./flagship.ts), and tests use the in-memory fake (./fake.ts) or an
// in-memory Flagship binding. No real Flagship calls in tests or CI.

export interface FlagProvider {
  /**
   * The flag's value for the context, or `fallback` when the provider can't
   * evaluate it. May also throw or never settle: the evaluator
   * (./evaluate.ts) turns every one of those into the safe value.
   */
  boolVariation(flag: FlagKey, context: FamilyFlagContext, fallback: false): Promise<boolean>;
}
