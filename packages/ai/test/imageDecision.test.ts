import { describe, expect, it } from "vitest";
import { createImageModerator, createOutputModerator, createTextModerator, decideImage, readAzureImageVerdict, type AzureLevels, type ImageClassifier } from "../src";
import { recordingLogger } from "./helpers";

// The image moderation decision table (SS-205, owner decision 2026-12-22):
// Violence 2 alone passes with a note for the parent; everything else above 0
// is held. Fixtures of Azure's answer only, no vendor call and no picture.

const levels = (l: Partial<AzureLevels>): AzureLevels => ({ Hate: 0, SelfHarm: 0, Sexual: 0, Violence: 0, ...l });
const answer = (l: Partial<AzureLevels>) => Response.json({ categoriesAnalysis: Object.entries(levels(l)).map(([category, severity]) => ({ category, severity })) });
const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1]);

describe("the decision table", () => {
  it("Violence 0 passes; Violence 2 alone passes with its note", () => {
    expect(decideImage(levels({}))).toEqual({ flagged: false });
    expect(decideImage(levels({ Violence: 2 }))).toEqual({ flagged: false, note: "fantasy_violence" });
  });

  it.each([
    [{ Violence: 4 }, "violence", "medium"],
    [{ Violence: 6 }, "violence", "high"],
    // Levels Azure's four-level answer doesn't use: only exactly 2 passes.
    [{ Violence: 1 }, "violence", "low"],
    [{ Violence: 3 }, "violence", "low"],
  ] as const)("%o is held", (scores, category, severity) => {
    expect(decideImage(levels(scores))).toEqual({ flagged: true, category, severity });
  });

  const others = [["Hate", "hate"], ["SelfHarm", "self_harm"], ["Sexual", "sexual_content"]] as const;
  const severities = [[2, "low"], [4, "medium"], [6, "high"]] as const;
  it.each(others.flatMap(([azure, category]) => severities.map(([level, severity]) => [azure, level, category, severity] as const)))(
    "%s %i is held, alone and with Violence 2",
    (azure, level, category, severity) => {
      expect(decideImage(levels({ [azure]: level }))).toEqual({ flagged: true, category, severity });
      expect(decideImage(levels({ [azure]: level, Violence: 2 }))).toEqual({ flagged: true, category, severity });
    },
  );

  it("reads Azure's answer through the table, and a category named twice counts at its worst", async () => {
    await expect(readAzureImageVerdict(answer({ Violence: 2 }))).resolves.toEqual({ flagged: false, note: "fantasy_violence" });
    await expect(readAzureImageVerdict(answer({ Violence: 4 }))).resolves.toMatchObject({ flagged: true });
    const twice = [...["Hate", "SelfHarm", "Sexual"].map((category) => ({ category, severity: 0 })), { category: "Violence", severity: 6 }, { category: "Violence", severity: 2 }];
    await expect(readAzureImageVerdict(Response.json({ categoriesAnalysis: twice }))).resolves.toEqual({ flagged: true, category: "violence", severity: "high" });
  });
});

describe("the note goes with the passed image", () => {
  const classifier: ImageClassifier = { classify: async () => ({ flagged: false, note: "fantasy_violence" }) };
  const context = { feature: "magic_polish" as const, familyId: "fam_test_1", childProfileId: "kid_test_1", bookId: "book_test_1", pageId: "page_test_1" };

  it("from the moderator, logged as a code only, and from the AI output moderator", async () => {
    const log = recordingLogger();
    const image = createImageModerator({ classifier, flags: { isEnabled: async () => true }, logger: log.logger });
    await expect(image.check({ bytes: png, contentType: "image/png" }, { familyId: "fam_test_1" })).resolves.toEqual({ outcome: "passed", note: "fantasy_violence" });
    expect(log.lines.map((l) => l.event)).toEqual(["image_moderation.noted"]);
    expect(JSON.stringify(log.lines)).not.toContain("fam_test_1");
    await expect(createOutputModerator({ text: createTextModerator(), image }).moderate({ kind: "image", bytes: png, contentType: "image/png" }, context)).resolves.toEqual({
      decision: "allow",
      imageNote: "fantasy_violence",
    });
  });
});
