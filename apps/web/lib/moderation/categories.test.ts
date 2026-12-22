import { childSafetyImageCategories, imageModerationCategories, imageModerationNotes } from "@storybook-studio/ai";
import { assetModerationNotes, childSafetyCategories } from "@storybook-studio/db/access";
import { describe, expect, it } from "vitest";

// SS-107 (Codex, PR #87): image moderation names a flag with a child-safety
// category whenever it finds one, so the review queue's second-reviewer rule
// applies. The two packages keep separate lists; this keeps them in step.

describe("image moderation categories and the review queue", () => {
  it("every image category the review queue treats as child safety is one image moderation puts first", () => {
    const protectedImage = imageModerationCategories.filter((c) => (childSafetyCategories as readonly string[]).includes(c));
    expect([...childSafetyImageCategories].sort()).toEqual([...protectedImage].sort());
  });

  it("every note image moderation gives is one the database can store (SS-205)", () => {
    expect([...assetModerationNotes]).toEqual([...imageModerationNotes]);
  });
});
