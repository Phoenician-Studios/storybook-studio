import type { FlagEvaluator } from "@storybook-studio/flags";
import { describe, expect, it } from "vitest";
import { printPictureRule } from "../src/print/pictureRule";

// The print job's picture rule (SS-184): the family's `image-moderation`
// flag on means every picture must have passed moderation. Synthetic IDs.

function evaluator(on: ReadonlySet<string>, asked: [string, string][]): FlagEvaluator {
  return {
    isEnabled: async (flag, familyId) => {
      asked.push([flag, familyId]);
      return flag === "image-moderation" && on.has(familyId);
    },
  };
}

describe("printPictureRule", () => {
  it("pictures must pass while the family's image-moderation flag is on; nothing extra while it is off", async () => {
    const asked: [string, string][] = [];
    const rule = printPictureRule(async () => evaluator(new Set(["fam-on"]), asked));
    expect(await rule({ familyId: "fam-on" })).toEqual({ picturesMustPass: true });
    expect(await rule({ familyId: "fam-off" })).toEqual({});
    expect(asked).toEqual([
      ["image-moderation", "fam-on"],
      ["image-moderation", "fam-off"],
    ]);
  });

  it("builds the flag evaluator once, and asks the flag fresh every time", async () => {
    let built = 0;
    const asked: [string, string][] = [];
    const rule = printPictureRule(async () => {
      built++;
      return evaluator(new Set(), asked);
    });
    await rule({ familyId: "fam-a" });
    await rule({ familyId: "fam-a" });
    expect(built).toBe(1);
    expect(asked).toHaveLength(2);
  });

  it("an evaluator that can't be built fails the check, so the job retries", async () => {
    const rule = printPictureRule(() => Promise.reject(new Error("no flags")));
    await expect(rule({ familyId: "fam-a" })).rejects.toThrow("no flags");
  });
});
