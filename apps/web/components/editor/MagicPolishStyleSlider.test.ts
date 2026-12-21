import { magicPolishStyles } from "@storybook-studio/db/access";
import { describe, expect, it } from "vitest";
import { magicPolishStartStyle, magicPolishStyleSteps } from "./MagicPolishStyleSlider";

// SS-85: the slider's steps are exactly the server's fixed prompt steps, in
// order from "My drawing" to "Storybook", and it starts at the "My drawing" end.
describe("magicPolishStyleSteps", () => {
  it("lists every style the server accepts once, in slider order", () => {
    expect(magicPolishStyleSteps.map((s) => s.style)).toEqual([...magicPolishStyles]);
    expect(magicPolishStyleSteps.map((s) => s.name)).toEqual(["My drawing", "A bit of magic", "Storybook"]);
  });

  it("starts at the 'My drawing' end, the server's default", () => {
    expect(magicPolishStartStyle).toBe("close");
    expect(magicPolishStyleSteps[0]?.style).toBe(magicPolishStartStyle);
  });
});
