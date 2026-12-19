import { describe, expect, it } from "vitest";
import { creditAfterSave, scribeChoices, type ScribeCredit } from "./scribe";

// Scribe mode's credit view (SS-72). Synthetic nicknames only.

const kids = [
  { childProfileId: "child-a", nickname: "Kid A" },
  { childProfileId: "child-b", nickname: "Kid B" },
];
const empty: ScribeCredit = { hasWords: false, creditedChild: null, lockedToOther: false };

describe("scribe mode's credit view", () => {
  it("offers every writing child on an empty page", () => {
    expect(scribeChoices(kids, empty)).toEqual(kids);
  });

  it("after the first words are saved for child A, offers only child A (the server refuses B)", () => {
    const after = creditAfterSave(empty, "Synthetic first words", "child-a");
    expect(after).toEqual({ hasWords: true, creditedChild: "child-a", lockedToOther: false });
    expect(scribeChoices(kids, after)).toEqual([kids[0]]);
    // Later saves don't move the credit.
    expect(creditAfterSave(after, "Synthetic more words", "child-a")).toBe(after);
  });

  it("the parent's own first words lock scribing until the page is reassigned", () => {
    const after = creditAfterSave(empty, "Synthetic grown-up words", null);
    expect(after.lockedToOther).toBe(true);
    expect(scribeChoices(kids, after)).toEqual([]);
  });

  it("words nobody is credited with yet are credited by the next save", () => {
    const uncredited = { hasWords: true, creditedChild: null, lockedToOther: false };
    expect(creditAfterSave(uncredited, "Synthetic words", "child-b")).toEqual({ hasWords: true, creditedChild: "child-b", lockedToOther: false });
  });

  it("emptying the page frees it for the next first words", () => {
    const credited = { hasWords: true, creditedChild: "child-a", lockedToOther: false };
    const cleared = creditAfterSave(credited, "  ", "child-a");
    expect(scribeChoices(kids, cleared)).toEqual(kids);
    expect(creditAfterSave({ hasWords: true, creditedChild: null, lockedToOther: true }, "", null).lockedToOther).toBe(false);
  });
});
