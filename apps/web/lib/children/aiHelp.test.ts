import { aiFeatureSpecs, type AiFeature } from "@storybook-studio/ai";
import { describe, expect, it } from "vitest";
import { aiHelpers, aiLevelCopy, comingLater, helpersAt, helpersNotAt } from "./aiHelp";

// What the parent is told each AI level includes (SS-220) matches what the
// server enforces.

describe("the AI levels' contents", () => {
  it("lists every AI helper the server knows, at the level the server asks for", () => {
    for (const feature of Object.keys(aiFeatureSpecs) as AiFeature[]) {
      const row = aiHelpers.find((h) => h.key === feature);
      expect(row, feature).toBeDefined();
      expect(row?.from, feature).toBe(aiFeatureSpecs[feature].minimumLevel);
    }
  });

  it("includes nothing at Off, no picture helper at Light, and everything at Full", () => {
    expect(helpersAt("off")).toEqual([]);
    expect(helpersNotAt("off")).toEqual(aiHelpers);
    expect(helpersAt("light").map((h) => h.key)).not.toContain("magic_polish");
    expect(helpersNotAt("light").map((h) => h.key)).toEqual(["storylines", "page_ideas", "page_draft", "story_draft", "magic_polish", "page_picture"]);
    expect(helpersAt("full")).toEqual(aiHelpers);
    expect(helpersNotAt("full")).toEqual([]);
  });

  it("never lists an unbuilt helper as included", () => {
    const promised = JSON.stringify([aiHelpers, aiLevelCopy]);
    expect(promised).not.toMatch(/character keeper|animated/i);
    expect(comingLater).toMatch(/Character Keeper.*aren’t available yet/);
  });
});
