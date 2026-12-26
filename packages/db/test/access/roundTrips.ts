import { createDatabase, type D1Client, type Database } from "../../src/access";

interface Statement {
  bind(...values: unknown[]): Statement;
}
type Run = (...args: unknown[]) => Promise<unknown>;

/**
 * The same database, counting round trips in a row (SS-236): queries sent
 * together share one, a query that waits for another's answer adds one. That
 * number times the distance to D1 is what a person waits for, whatever the
 * number of queries.
 */
export function countRoundTrips(db: Database): { db: Database; roundTrips: () => number } {
  const { $client } = db as Database & { $client: unknown };
  const real = $client as { prepare(sql: string): Statement; batch: Run };
  const originals = new WeakMap<object, Statement>();
  let waiting: (() => void)[] = [];
  let running = 0;
  let rounds = 0;

  function sendNextRound(): void {
    if (running > 0 || waiting.length === 0) return;
    const batch = waiting;
    waiting = [];
    running = batch.length;
    rounds += 1;
    for (const send of batch) send();
  }

  async function inRound(query: () => Promise<unknown>): Promise<unknown> {
    await new Promise<void>((resolve) => {
      waiting.push(resolve);
      // After everything the caller sends in this turn has joined.
      setTimeout(sendNextRound, 5);
    });
    try {
      return await query();
    } finally {
      running -= 1;
      // After the code waiting for this answer has sent what comes next.
      if (running === 0) setTimeout(sendNextRound, 5);
    }
  }

  function wrap(statement: Statement): object {
    const wrapped: Record<string, unknown> = { bind: (...values: unknown[]) => wrap(statement.bind(...values)) };
    for (const method of ["all", "raw", "run", "first"]) {
      wrapped[method] = (...args: unknown[]) => inRound(() => (statement as unknown as Record<string, Run>)[method]!(...args));
    }
    originals.set(wrapped, statement);
    return wrapped;
  }

  const client = {
    prepare: (sql: string) => wrap(real.prepare(sql)),
    batch: (statements: object[]) => inRound(() => real.batch(statements.map((s) => originals.get(s) ?? s))),
  };
  return { db: createDatabase(client as unknown as D1Client), roundTrips: () => rounds };
}
