import { describe, expect, it } from "vitest";
import { openings } from "./openings";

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
