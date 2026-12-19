import { describe, expect, it } from "vitest";
import { flushPendingSaves, registerPendingSave, registerWordSwapper, registerWordsLock, registerWordsReplacer, replacePageWords, lockPageWords, swapPageWord } from "./pendingSaves";

describe("pending saves (SS-90)", () => {
  it("waits for every registered flush, and forgets one once unregistered", async () => {
    const calls: string[] = [];
    const offA = registerPendingSave(async () => {
      calls.push("a");
    });
    const offB = registerPendingSave(async () => {
      calls.push("b");
    });
    await flushPendingSaves();
    expect(calls.sort()).toEqual(["a", "b"]);
    offA();
    await flushPendingSaves();
    expect(calls.sort()).toEqual(["a", "b", "b"]);
    offB();
    await flushPendingSaves();
    expect(calls).toHaveLength(3);
  });
});

describe("words for one page (SS-90)", () => {
  it("reach only that page's editor, and nothing once it's gone", () => {
    const seen: string[] = [];
    const offA = registerWordsReplacer("page-a", (t) => seen.push(`a ${t}`));
    const offB = registerWordsReplacer("page-b", (t) => seen.push(`b ${t}`));
    const offLock = registerWordsLock("page-a", (l) => seen.push(`a locked ${String(l)}`));
    replacePageWords("page-a", "x");
    const releaseA = lockPageWords("page-a");
    const releaseB = lockPageWords("page-b");
    expect(seen).toEqual(["a locked false", "a x", "a locked true"]);
    releaseA();
    releaseB();
    offA();
    offLock();
    replacePageWords("page-a", "y");
    expect(seen).toEqual(["a locked false", "a x", "a locked true", "a locked false"]);
    offB();
  });
});

describe("the words lock (SS-90)", () => {
  it("stays locked until every holder lets go; a second release does nothing", () => {
    const states: boolean[] = [];
    const off = registerWordsLock("page-c", (locked) => states.push(locked));
    const first = lockPageWords("page-c");
    const second = lockPageWords("page-c");
    first();
    first();
    expect(states.at(-1)).toBe(true);
    second();
    expect(states.at(-1)).toBe(false);
    off();
  });

  it("an editor opened while a page is locked starts locked", () => {
    const release = lockPageWords("page-d");
    const states: boolean[] = [];
    const off = registerWordsLock("page-d", (locked) => states.push(locked));
    expect(states).toEqual([true]);
    release();
    expect(states).toEqual([true, false]);
    off();
  });
});

describe("swapping one word on a page (SS-78)", () => {
  it("reaches only that page's editor, says whether anything changed, and nothing once it's gone", () => {
    const seen: string[] = [];
    const offA = registerWordSwapper("page-a", (from, to) => (seen.push(`a ${from}>${to}`), true));
    const offB = registerWordSwapper("page-b", () => (seen.push("b"), false));
    expect(swapPageWord("page-a", "nite", "night")).toBe(true);
    expect(swapPageWord("page-b", "nite", "night")).toBe(false);
    expect(swapPageWord("page-c", "nite", "night")).toBe(false);
    expect(seen).toEqual(["a nite>night", "b"]);
    offA();
    offB();
    expect(swapPageWord("page-a", "nite", "night")).toBe(false);
    expect(seen).toHaveLength(2);
  });
});
