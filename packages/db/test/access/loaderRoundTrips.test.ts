import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Database } from "../../src/access";
import { loadBookPageResources, loadBookResource, loadPageResource } from "../../src/access/loaders";
import { localD1 } from "./d1";
import { countRoundTrips } from "./roundTrips";
import { ids, seed } from "./seed";

// Every access function starts by loading its resource, so a query added in a
// row here is paid several times on every screen (SS-236, docs/page-speed.md).
// Raise a number only when the new query needs the one before it.

let db: Database;
let dispose: () => Promise<void>;

beforeAll(async () => {
  ({ db, dispose } = await localD1());
  await seed(db);
});

afterAll(async () => {
  await dispose();
});

describe("round trips in a row", () => {
  it.each([
    ["a book", 2, (d: Database) => loadBookResource(d, ids.bookA)],
    ["a page", 3, (d: Database) => loadPageResource(d, ids.childPage)],
    ["all of a book's pages", 2, (d: Database) => loadBookPageResources(d, ids.bookA)],
  ] as const)("%s takes at most %i", async (_name, most, load) => {
    const counted = countRoundTrips(db);
    expect(await load(counted.db)).not.toBeNull();
    expect(counted.roundTrips()).toBeGreaterThan(0);
    expect(counted.roundTrips()).toBeLessThanOrEqual(most);
  });

  it("counts queries in a row, not queries sent together", async () => {
    const counted = countRoundTrips(db);
    const query = () => counted.db.query.book.findFirst();
    await Promise.all([query(), query(), query()]);
    expect(counted.roundTrips()).toBe(1);
    await query();
    await query();
    expect(counted.roundTrips()).toBe(3);
  });
});
