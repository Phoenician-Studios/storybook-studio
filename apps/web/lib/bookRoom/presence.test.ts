import { describe, expect, it } from "vitest";
import { presenceLines, presenceSentence, unknownPersonName, type PresenceName } from "./presence";

// Presence in words (SS-122). Synthetic names and IDs only.

const names: PresenceName[] = [
  { kind: "child", id: "child-a", name: "Kid A", avatar: "avatar-fox" },
  { kind: "parent", id: "parent-a", name: "Testdad", avatar: null },
];
const pageNumbers = { "page-1": 1, "page-4": 4 };
const me = { kind: "child", id: "child-a" } as const;
const grownUp = { kind: "parent", id: "parent-a" } as const;

describe("presenceLines", () => {
  it("names everyone else and where they are, leaving out the person looking", () => {
    const people = [
      { person: me, pageId: "page-1" },
      { person: grownUp, pageId: "page-4" },
    ];
    expect(presenceLines({ people, you: me }, names, pageNumbers, "page-1")).toEqual([
      { key: "parent:parent-a", kind: "parent", name: "Testdad", avatar: null, where: { kind: "page", number: 4 } },
    ]);
  });

  it("says 'this page' for someone on the same page, and 'the book' with no page or a page this one doesn't know", () => {
    const where = (pageId: string | null) => presenceLines({ people: [{ person: grownUp, pageId }], you: me }, names, pageNumbers, "page-1")[0]?.where;
    expect(where("page-1")).toEqual({ kind: "this_page" });
    expect(where(null)).toEqual({ kind: "book" });
    expect(where("page-added-later")).toEqual({ kind: "book" });
  });

  it("lists a person once, and names someone the page has no name for 'Someone', with no avatar", () => {
    const stranger = { kind: "child", id: "child-new" } as const;
    const people = [
      { person: grownUp, pageId: "page-4" },
      { person: grownUp, pageId: "page-1" },
      { person: stranger, pageId: null },
    ];
    const lines = presenceLines({ people, you: null }, names, pageNumbers, "page-1");
    expect(lines.map((l) => l.key)).toEqual(["parent:parent-a", "child:child-new"]);
    expect(lines[1]).toMatchObject({ name: unknownPersonName, avatar: null });
  });

  it("is empty when nobody else is in the book", () => {
    expect(presenceLines({ people: [{ person: me, pageId: "page-1" }], you: me }, names, pageNumbers, "page-1")).toEqual([]);
  });
});

describe("presenceSentence", () => {
  it("puts each place into words", () => {
    expect(presenceSentence({ name: "Kid A", where: { kind: "page", number: 4 } })).toBe("Kid A is on page 4");
    expect(presenceSentence({ name: "Kid A", where: { kind: "this_page" } })).toBe("Kid A is on this page too");
    expect(presenceSentence({ name: "Kid A", where: { kind: "book" } })).toBe("Kid A is in the book");
  });
});
