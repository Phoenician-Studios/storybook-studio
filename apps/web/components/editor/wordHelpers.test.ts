import { describe, expect, it } from "vitest";
import { editorFrameClass, hasWordHelpers } from "./wordHelpers";

const label = { text: "AI helper", kidText: "A computer helped with this." };

describe("the editor's room for word helpers (SS-246)", () => {
  it("is the app's usual width while there are none", () => {
    expect(hasWordHelpers({})).toBe(false);
    expect(editorFrameClass({})).toContain("max-w-6xl");
  });

  it("is wider with any of them", () => {
    for (const page of [{ storyCoach: { label } }, { writingHelp: { label } }, { pageDraft: { label } }, { wordHelper: { label } }, { voiceTyping: true }]) {
      expect(hasWordHelpers(page), JSON.stringify(page)).toBe(true);
      expect(editorFrameClass(page)).toContain("max-w-[1664px]");
    }
  });

  it("leaves no empty column for someone who doesn't write here", () => {
    expect(hasWordHelpers({ canWrite: false, voiceTyping: true, wordHelper: { label }, pageDraft: { label } })).toBe(false);
  });
});
