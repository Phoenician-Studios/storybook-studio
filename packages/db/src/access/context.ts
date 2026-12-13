import type { Actor } from "@storybook-studio/policy";
import type { Database } from "./db";

/**
 * What every data-access function receives: the database and the actor the
 * session layer verified. Build one per request; never from client input.
 */
export interface AccessContext {
  readonly db: Database;
  readonly actor: Actor;
}
