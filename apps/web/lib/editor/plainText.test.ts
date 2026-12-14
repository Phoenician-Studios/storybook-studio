import { describe, expect, it } from "vitest";
import { plainText, textToContent } from "./plainText";

describe("textToContent", () => {
  it("round-trips saved words exactly, blank lines and spaces included", () => {
    for (const text of ["", "Pip woke up.", "Pip woke up.\n\n  The moon was gone! ", "teh $& dragon\nline two"]) {
      expect(plainText(textToContent(text))).toBe(text);
    }
  });
});
