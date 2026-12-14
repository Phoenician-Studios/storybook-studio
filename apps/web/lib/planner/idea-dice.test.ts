import { describe, expect, it } from "vitest";
import { diceFaces, diceSteps, rollDice } from "./idea-dice";

describe("idea dice", () => {
  it("always gives one face from each die", () => {
    for (let i = 0; i < 200; i++) {
      const roll = rollDice();
      for (const step of diceSteps) expect(diceFaces[step]).toContain(roll[step]);
    }
  });

  it("covers the first and last faces at the edges of the random range", () => {
    expect(rollDice(() => 0)).toEqual({ hero: diceFaces.hero[0], place: diceFaces.place[0], problem: diceFaces.problem[0] });
    expect(rollDice(() => 0.999999)).toEqual({
      hero: diceFaces.hero.at(-1),
      place: diceFaces.place.at(-1),
      problem: diceFaces.problem.at(-1),
    });
  });

  it("has a dozen distinct, short faces per die", () => {
    for (const step of diceSteps) {
      const faces = diceFaces[step];
      expect(faces.length).toBeGreaterThanOrEqual(12);
      expect(new Set(faces).size).toBe(faces.length);
      for (const face of faces) expect(face.split(" ").length).toBeLessThanOrEqual(10);
    }
  });
});
