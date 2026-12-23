import { closeSync, mkdirSync, openSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

export interface SpendLedger {
  /** Spent by earlier runs. */
  readonly spent: number;
  save(spentUsd: number): void;
  /** Lets the next run open the ledger. Safe to call twice. */
  release(): void;
}

function readSpent(path: string): number {
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return 0;
    throw error;
  }
  const spent = (JSON.parse(text) as { spentUsd?: unknown }).spentUsd;
  if (typeof spent !== "number" || !Number.isFinite(spent) || spent < 0) throw new Error("The spend ledger is unreadable");
  return spent;
}

/**
 * Opens the file that carries the spend from one live run to the next, and
 * locks it until `release`. Each run keeps its own running total, so two at
 * once would miss each other's calls and could pass the cap together: the
 * second is refused. The lock is taken before the balance is read.
 *
 * A killed run leaves its lock behind. That is refused too, not guessed at.
 */
export function openLedger(path: string): SpendLedger {
  const lock = `${path}.lock`;
  mkdirSync(dirname(path), { recursive: true });
  try {
    closeSync(openSync(lock, "wx"));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    throw new Error(`Another live run holds the spend ledger. If none is running, delete ${lock}`);
  }
  let held = true;
  const release = () => {
    if (held) rmSync(lock, { force: true });
    held = false;
  };
  try {
    return {
      spent: readSpent(path),
      save: (spentUsd) => writeFileSync(path, `${JSON.stringify({ spentUsd })}\n`),
      release,
    };
  } catch (error) {
    release();
    throw error;
  }
}
