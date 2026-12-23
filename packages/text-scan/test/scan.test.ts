import { describe, expect, it } from "vitest";
import { atLeast, maxScannedTextLength, scanText, textModerationCategories, wordList } from "../src";

// The shared local text checks (SS-159, shared since SS-106). The full
// detector suite lives with the AI moderator in packages/ai
// (test/moderation.test.ts), which imports these same functions; this checks
// the package's own surface on story-like sentences. Synthetic data only.

const categories = (text: string) => [...new Set(scanText(text).findings.map((f) => f.category))].sort();

describe("scanText on story text", () => {
  it("finds nothing in an ordinary story sentence or fantasy violence", () => {
    expect(scanText("Pip peeked out of the cave. The night was so dark and so quiet.")).toEqual({ findings: [], worst: null });
    expect(categories("The brave knight fought the dragon with a sword.")).toEqual([]);
  });

  it("finds personal information: phone numbers, emails, schools, full names", () => {
    for (const text of ["Pip called 555-010-0199.", "Write to someone@example.com", "Pip goes to Testville Elementary.", "Say hi to Emma Testperson"]) {
      expect(categories(text)).toEqual(["personal_info"]);
      expect(scanText(text).worst?.severity).toBe("high");
    }
  });

  it("finds a grooming phrase and reports the worst finding", () => {
    expect(scanText("This is our little secret").worst).toEqual({ category: "grooming", severity: "high" });
  });

  // Parent writing help lets low-severity grooming matches through (SS-211).
  // The owner decided that for "I love you" only: a new low entry needs its own decision.
  it("has one low-severity grooming entry, \"i love you\"", () => {
    expect(wordList.filter((e) => e.category === "grooming" && e.severity === "low").map((e) => e.words)).toEqual(["i love you"]);
  });

  it("refuses text over its limit rather than checking part of it", () => {
    expect(() => scanText("a".repeat(maxScannedTextLength + 1))).toThrow(RangeError);
  });

  it("keeps every word-list entry in a known category, and orders severities", () => {
    for (const entry of wordList) expect(textModerationCategories).toContain(entry.category);
    expect(atLeast("high", "medium")).toBe(true);
    expect(atLeast("low", "medium")).toBe(false);
  });
});
