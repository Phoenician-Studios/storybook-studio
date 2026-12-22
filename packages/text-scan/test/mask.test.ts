import { describe, expect, it } from "vitest";
import { maskedText, maskPersonalInfo, maxScannedTextLength, scanText } from "../src";

// Masking personal information in a copy that leaves the family (SS-103).
// Synthetic data only.

const found = (text: string) => scanText(text).findings.some((f) => f.category === "personal_info");

describe("maskPersonalInfo", () => {
  it("leaves an ordinary story exactly as written, spaces and line breaks included", () => {
    for (const text of ["", "Pip peeked out.  The night was dark!\n\nThen…  a noise?", "Pip has 3 friends."]) expect(maskPersonalInfo(text)).toBe(text);
  });

  it("takes out the whole sentence that holds personal details, and only that one", () => {
    expect(maskPersonalInfo("Pip went home. Pip lives at 42 Example Lane. It was late.")).toBe(`Pip went home. ${maskedText} It was late.`);
    expect(maskPersonalInfo("Say hi to Emma Testperson!\nThe end.")).toBe(`${maskedText}\nThe end.`);
    expect(maskPersonalInfo("Pip goes to Testville Elementary.")).toBe(maskedText);
    expect(maskPersonalInfo('"Write to someone@example.com." Pip nodded.')).toBe(`${maskedText} Pip nodded.`);
  });

  it("never leaves a finding behind, even one split over sentences", () => {
    for (const text of [
      "Call 555. 010. 0199 now. Bye.",
      "Call 555-010-0199/555-010-0188. Or someone at mail dot com. Emma Testperson lives at 42 Example Lane.",
      "someone@\nexample.com",
      "five five five. one two three four.",
    ]) {
      expect(found(maskPersonalInfo(text)), text).toBe(false);
    }
  });

  it("refuses text over the scanner's limit rather than passing it on unchecked", () => {
    expect(() => maskPersonalInfo("a".repeat(maxScannedTextLength + 1))).toThrow(RangeError);
  });
});
