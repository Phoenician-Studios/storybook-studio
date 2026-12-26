import { describe, expect, it } from "vitest";
import {
  aboutTheAuthorPage,
  BORDER_FITS_MARGIN,
  BORDER_WIDTH_IN,
  borderBox,
  contains,
  contrastRatio,
  copyrightPage,
  isThemeId,
  joinNames,
  pageGeometry,
  printFonts,
  themeIds,
  themes,
  trimIds,
  type Author,
} from "../src";

describe("themes", () => {
  it("has at least four launch themes", () => {
    expect(themeIds.length).toBeGreaterThanOrEqual(4);
    expect(themeIds.every(isThemeId)).toBe(true);
    expect(isThemeId("neon")).toBe(false);
  });

  it("keeps every stored theme ID, in order, with the Phase 2 themes added at the end (SS-133)", () => {
    // Books store the ID (`theme.palette_key`): renaming or removing one would change a saved book's look.
    expect(themeIds).toEqual(["night_sky", "meadow", "sunrise", "marigold", "berry", "ocean", "lavender", "bubblegum", "cocoa"]);
    expect(new Set(themeIds.map((id) => themes[id].name)).size).toBe(themeIds.length);
    expect(new Set(themeIds.map((id) => themes[id].coverColor)).size).toBe(themeIds.length);
  });

  it.each(themeIds)("%s: cover text and page text meet WCAG AA contrast (4.5:1)", (id) => {
    const theme = themes[id];
    expect(theme.id).toBe(id);
    expect(contrastRatio(theme.coverTextColor, theme.coverColor)).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(theme.pageTextColor, "#FFFFFF")).toBeGreaterThanOrEqual(4.5);
  });

  it.each(themeIds)("%s: uses only fonts licensed for print", (id) => {
    const theme = themes[id];
    for (const font of [theme.titleFont, theme.textFont]) {
      expect(printFonts[font].license).toBe("OFL-1.1");
    }
  });

  it("computes WCAG contrast", () => {
    expect(contrastRatio("#000000", "#FFFFFF")).toBeCloseTo(21);
    expect(contrastRatio("#777777", "#777777")).toBeCloseTo(1);
    expect(() => contrastRatio("red", "#FFFFFF")).toThrow();
  });
});

describe("page border", () => {
  it.each(trimIds)("%s: sits inside the trim and outside every layout's text box", (trim) => {
    const border = borderBox(trim);
    const outer = { ...border, x: border.x - BORDER_WIDTH_IN / 2, y: border.y - BORDER_WIDTH_IN / 2, width: border.width + BORDER_WIDTH_IN, height: border.height + BORDER_WIDTH_IN };
    const single = pageGeometry(trim, "text_only");
    expect(contains(single.trimBox, outer)).toBe(true);
    // The border's inner edge stays outside the safe area, so it never touches the words.
    const inner = { x: border.x + BORDER_WIDTH_IN / 2, y: border.y + BORDER_WIDTH_IN / 2, width: border.width - BORDER_WIDTH_IN, height: border.height - BORDER_WIDTH_IN };
    for (const safe of single.safeBoxes) expect(contains(inner, safe)).toBe(true);
    expect(BORDER_FITS_MARGIN).toBe(true);
  });
});

const mia: Author = { kind: "child", nickname: "Mia", ageBand: "5-8" };
const leo: Author = { kind: "child", nickname: "Leo", ageBand: "9-12" };
const dad: Author = { kind: "grown_up", displayName: "Dad" };

describe("About the Author page", () => {
  it("uses only the nickname and age band", () => {
    const page = aboutTheAuthorPage([mia]);
    expect(page.heading).toBe("About the Author");
    expect(page.lines).toEqual(["Mia made this book at age 5 to 8."]);
  });

  it("lists every author, children and grown-ups", () => {
    const page = aboutTheAuthorPage([mia, leo, dad]);
    expect(page.heading).toBe("About the Authors");
    expect(page.lines).toEqual([
      "Mia made this book at age 5 to 8.",
      "Leo made this book at age 9 to 12.",
      "Dad helped make this book.",
    ]);
  });

  it("can't show anything else about a child, even if extra fields are passed", () => {
    const withExtras = { ...mia, surname: "Synthetic", school: "Synthetic School", age: 7 } as Author;
    const text = aboutTheAuthorPage([withExtras]).lines.join(" ");
    expect(text).not.toMatch(/Synthetic|School|7\b/);
  });

  it("needs at least one author", () => {
    expect(() => aboutTheAuthorPage([])).toThrow();
  });
});

describe("copyright page", () => {
  const finishedOn = new Date(Date.UTC(2026, 11, 13));

  it("leaves no blank line for a book without a title (SS-221)", () => {
    const page = copyrightPage({ title: " ", authors: [mia], finishedOn, usedAiHelpers: false, wordsDraftedByAi: false, aiMadePictures: false });
    expect(page.lines[0]).toMatch(/^Text and pictures ©/);
  });

  it("is generated from the title, the authors and the date", () => {
    const page = copyrightPage({ title: "Pip and the Very Dark Night", authors: [mia, dad], finishedOn, usedAiHelpers: false, wordsDraftedByAi: false, aiMadePictures: false });
    expect(page.lines).toEqual([
      "Pip and the Very Dark Night",
      "Text and pictures © 2026 Mia and Dad.",
      "Finished on December 13, 2026.",
      "Made with Storybook Studio.",
    ]);
  });

  it("says AI helpers were used whenever they were", () => {
    const page = copyrightPage({ title: "A", authors: [mia], finishedOn, usedAiHelpers: true, wordsDraftedByAi: true, aiMadePictures: false });
    expect(page.lines).toContain("Some pictures or words were polished with AI helpers.");
  });

  it("says so when AI made a picture from the words (SS-237)", () => {
    const line = "Some pictures were made by an AI helper from the words of the story.";
    const lines = (aiMadePictures: boolean) => copyrightPage({ title: "A", authors: [mia], finishedOn, usedAiHelpers: false, wordsDraftedByAi: false, aiMadePictures }).lines;
    expect(lines(true)).toContain(line);
    expect(lines(false)).not.toContain(line);
  });

  it("joins names naturally", () => {
    expect(joinNames(["Mia"])).toBe("Mia");
    expect(joinNames(["Mia", "Dad"])).toBe("Mia and Dad");
    expect(joinNames(["Mia", "Leo", "Dad"])).toBe("Mia, Leo and Dad");
  });
});
