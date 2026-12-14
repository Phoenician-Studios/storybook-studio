import { describe, expect, it } from "vitest";
import { expectNoText, textValues } from "./noContent";

// The helper behind the "no content" checks (SS-175): it must still catch text in
// any field, and must never trip on a random UUID or a timestamp.

describe("expectNoText", () => {
  it("ignores random UUIDs, numbers and dates, which can't hold the words", () => {
    const row = { id: "a6ccd2b8-46d1-4378-969e-c5030f405551", at: new Date(1_765_555_000_000), n: 5550, nested: [{ id: "632a806d-5625-4aa5-8f46-7d04e036555d" }] };
    expect(() => expectNoText(row, ["555"])).not.toThrow();
    expect(textValues(row)).toEqual([]);
  });

  it("catches the needle in any other string, however deep", () => {
    expect(() => expectNoText({ category: "personal_info", note: "call 555-010-0199" }, ["555"])).toThrow();
    expect(() => expectNoText({ a: [{ b: { c: "Pip" } }] }, ["Pip"])).toThrow();
    expect(() => expectNoText([{ field: "page_text" }, "x555y"], ["555"])).toThrow();
    // A string that only looks partly like a UUID is still checked.
    expect(() => expectNoText({ id: "fam-555" }, ["555"])).toThrow();
    expect(() => expectNoText({ id: "a6ccd2b8-46d1-4378-969e-c5030f405551 555" }, ["555"])).toThrow();
  });
});
