import { isPagePictureSize, pagePictureSize } from "@storybook-studio/ai";
import { layoutIds, pageGeometry } from "@storybook-studio/book-layout";
import { describe, expect, it } from "vitest";
import { juniorCards } from "../../../apps/web/lib/planner/junior-cards";
import { heroCardWords, pagePictureSource, placeCardWords } from "../src/pagePictureSource";

// What a page picture starts from (SS-237). Synthetic words only.

const idsOf = (step: string) => juniorCards.find((card) => card.step === step)?.choices.map((c) => c.id);

describe("pagePictureSource", () => {
  it("has words for exactly the planner's hero and place cards", () => {
    expect(Object.keys(heroCardWords)).toEqual(idsOf("hero"));
    expect(Object.keys(placeCardWords)).toEqual(idsOf("place"));
  });

  it("uses typed answers as they are, a card's words by its ID, and the kinds by name", () => {
    expect(
      pagePictureSource({ text: "Words.", subject: { hero: { kind: "typed", text: "Olo" }, traits: "sleepy", place: { kind: "choice", choiceId: "sea" }, storyTypes: ["fairy_tale"] } } as never),
    ).toEqual({ pageWords: "Words.", character: "Olo", traits: "sleepy", place: "under the sea", kinds: ["fairy tale"] });
  });

  it("needs only the page's words: no plan, or a card we don't know, adds nothing", () => {
    const nothing = { pageWords: "Words.", character: "", traits: "", place: "", kinds: [] };
    expect(pagePictureSource({ text: "Words.", subject: null })).toEqual(nothing);
    expect(pagePictureSource({ text: "Words.", subject: { hero: { kind: "choice", choiceId: "nobody" }, traits: "", place: null, storyTypes: [] } })).toEqual(nothing);
  });

  it("never paints the child themselves for \"A kid like me\"", () => {
    expect(heroCardWords.kid).toBe("a made-up kid");
  });
});

describe("a picture for every layout", () => {
  it("has its box's shape and enough detail to print (150 DPI blocks a book, SS-95)", () => {
    for (const trim of ["hardcover_8_5x8_5", "softcover_8x8"] as const) {
      for (const layout of layoutIds) {
        const { picture } = pageGeometry(trim, layout);
        if (picture === undefined) continue;
        // The job makes every picture for the hardcover, the larger of the two.
        const size = pagePictureSize(pageGeometry("hardcover_8_5x8_5", layout).picture ?? picture);
        expect(isPagePictureSize(size), size).toBe(true);
        const [width = 0, height = 0] = size.split("x").map(Number);
        expect(Math.min(width / picture.width, height / picture.height), `${trim} ${layout}`).toBeGreaterThanOrEqual(150);
        expect(Math.abs(width / height / (picture.width / picture.height) - 1), `${trim} ${layout}`).toBeLessThan(0.05);
      }
    }
  });
});
