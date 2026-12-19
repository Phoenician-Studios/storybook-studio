import { describe, expect, it } from "vitest";
import { openings, singles } from "./openings";

describe("openings", () => {
  it("shows page 1 alone on the right, then pairs, and the last even page alone on the left", () => {
    expect(openings(4)).toEqual([
      [null, 1],
      [2, 3],
      [4, null],
    ]);
    expect(openings(5)).toEqual([
      [null, 1],
      [2, 3],
      [4, 5],
    ]);
    expect(openings(0)).toEqual([]);
    expect(() => openings(-1)).toThrow();
  });
});

describe("singles", () => {
  it("shows every page alone, odd pages on the right and even pages on the left", () => {
    expect(singles(3)).toEqual([
      [null, 1],
      [2, null],
      [null, 3],
    ]);
    expect(singles(0)).toEqual([]);
    expect(() => singles(1.5)).toThrow();
  });
});
