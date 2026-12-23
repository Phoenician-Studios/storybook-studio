import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { openLedger } from "../eval/live/ledger";

describe("the live tests' spend ledger", () => {
  let dir: string;
  let path: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "spend-ledger-"));
    path = join(dir, "ledger.json");
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it("starts at zero and carries the spend to the next run", () => {
    const first = openLedger(path);
    expect(first.spent).toBe(0);
    first.save(0.25);
    first.release();
    const second = openLedger(path);
    expect(second.spent).toBe(0.25);
    second.release();
  });

  it("refuses a second run while one holds the ledger", () => {
    const first = openLedger(path);
    expect(() => openLedger(path)).toThrow(/Another live run/);
    first.release();
    openLedger(path).release();
  });

  it("doesn't let a finished run release the next run's lock", () => {
    const first = openLedger(path);
    first.release();
    const second = openLedger(path);
    first.release();
    expect(() => openLedger(path)).toThrow(/Another live run/);
    second.release();
  });

  it("refuses an unreadable balance and leaves no lock behind", () => {
    writeFileSync(path, '{"spentUsd":"lots"}');
    expect(() => openLedger(path)).toThrow(/unreadable/);
    expect(existsSync(`${path}.lock`)).toBe(false);
  });
});
