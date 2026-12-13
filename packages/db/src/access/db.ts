import { drizzle, type DrizzleD1Database } from "drizzle-orm/d1";
import * as schema from "../schema";

/**
 * The D1 binding as Drizzle's D1 driver accepts it. Without
 * @cloudflare/workers-types loaded this is loose; the Worker's generated
 * binding types (SS-29) make it exact.
 */
export type D1Client = Parameters<typeof drizzle>[0];

/** A typed Drizzle client over D1. Only data-access modules use it. */
export type Database = DrizzleD1Database<typeof schema>;

export function createDatabase(d1: D1Client): Database {
  return drizzle(d1, { schema });
}
