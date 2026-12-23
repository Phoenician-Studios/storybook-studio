import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";

// Semantic colours and the shared components that use them (SS-186,
// docs/skins.md): every pairing a Button or Notice variant draws keeps WCAG
// 2.1 AA contrast, and grown-up screens take their colours from the tokens,
// never from a hex written into a screen.

const root = join(__dirname, "..");
const css = readFileSync(join(__dirname, "globals.css"), "utf8");
const tokens = new Map([...css.matchAll(/--color-([a-z-]+):\s*(#[0-9a-f]{6});/g)].map((m) => [m[1] ?? "", m[2] ?? ""]));

function colour(name: string): string {
  if (name === "white") return "#ffffff";
  const value = tokens.get(name);
  if (!value) throw new Error(`No --color-${name} in globals.css`);
  return value;
}
function luminance(hex: string): number {
  const channel = (i: number) => {
    const v = parseInt(hex.slice(i, i + 2), 16) / 255;
    return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(1) + 0.7152 * channel(3) + 0.0722 * channel(5);
}
function contrast(a: string, b: string): number {
  const la = luminance(colour(a));
  const lb = luminance(colour(b));
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

describe("semantic colours", () => {
  it("defines the danger and warning tokens", () => {
    for (const name of ["danger", "danger-dark", "danger-soft", "warning", "warning-soft", "staff-view"]) expect(tokens.has(name), name).toBe(true);
  });

  // Text: 4.5:1 (WCAG 1.4.3). [text, ground, where it is drawn]
  it.each([
    ["white", "teal", "primary button"],
    ["white", "teal-dark", "primary button, hover"],
    ["ink", "white", "secondary button"],
    ["teal-dark", "teal-soft", "secondary button, hover, and the current section in the navigation"],
    ["ink", "paper", "the parent ground, and sign-out button, hover"],
    ["ink-muted", "paper", "small print on the parent ground and in its panels"],
    ["teal", "paper", "text link on the parent ground"],
    ["error", "paper", "form message on the parent ground"],
    ["ink", "line", "draft badge"],
    ["ink", "marigold-soft", "parent banner, story sparks and steps"],
    ["ink-muted", "teal-soft", "small print in the AI level that is picked"],
    ["teal", "warning-soft", "link in a warning notice"],
    ["white", "cover-night", "title on a book cover"],
    ["white", "cover-lagoon", "title on a book cover"],
    ["ink", "cover-sky", "title on a book cover, and a parent banner"],
    ["ink", "cover-rose", "title on a book cover, and a parent banner"],
    ["ink", "marigold", "title on a book cover"],
    ["teal", "white", "quiet button and text link"],
    ["teal", "teal-soft", "quiet button, hover"],
    ["white", "danger", "danger button"],
    ["white", "danger-dark", "danger button, hover"],
    ["danger-dark", "white", "heading of a destructive section"],
    ["ink", "teal-soft", "info notice"],
    ["ink", "warning-soft", "warning notice"],
    ["ink-muted", "warning-soft", "small print in a warning notice"],
    ["ink", "danger-soft", "danger notice"],
    ["ink-muted", "danger-soft", "small print in a danger notice"],
    ["ink-muted", "line", "unselected segment of the AI level control"],
    ["error", "white", "form message"],
    ["ink", "staff-view", "staff view banner and the open-view notice"],
  ])("%s on %s is 4.5:1 or more (%s)", (text, ground) => {
    expect(contrast(text, ground)).toBeGreaterThanOrEqual(4.5);
  });

  // Icons and control edges: 3:1 (WCAG 1.4.11).
  it.each([
    ["warning", "warning-soft", "warning icon"],
    ["danger", "danger-soft", "danger icon"],
    ["teal", "teal-soft", "tick in an info notice"],
    ["ink", "white", "secondary button border"],
    ["danger", "white", "danger button against the card"],
    ["ink", "staff-view", "border of the staff view banner and its notice"],
  ])("%s on %s is 3:1 or more (%s)", (mark, ground) => {
    expect(contrast(mark, ground)).toBeGreaterThanOrEqual(3);
  });
});

// "Done when" of SS-186, kept true: no hex colour in the grown-up screens or
// the components only they use. A colour belongs in globals.css as a token.
// Staff and admin screens and their components joined in SS-192.
const guarded = [
  "app/(parent)",
  "app/(account)",
  "app/(staff)",
  "app/(admin)",
  "components/grownUp",
  "components/ui",
  "components/account",
  "components/consent",
  "components/parent",
  "components/privacy",
  "components/staff",
  "components/staffView",
];

/** A hex colour (3, 4, 6 or 8 digits). Not an in-page link (`href="#add"`), an HTML entity or part of a longer word or URL fragment. */
const hexColour = /(?<![\w&/]|href=["'`{]{1,2})#(?:[0-9a-fA-F]{8}|[0-9a-fA-F]{6}|[0-9a-fA-F]{3,4})\b/g;

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return sourceFiles(path);
    return /\.(tsx?|css)$/.test(name) && !/\.test\.tsx?$/.test(name) ? [path] : [];
  });
}

describe("no hard-coded colours on grown-up screens", () => {
  it("recognises hex colours and nothing else", () => {
    const found = (text: string) => text.match(hexColour) ?? [];
    expect(found('className="bg-[#B3261E] text-[#fff]"')).toEqual(["#B3261E", "#fff"]);
    expect(found('<path stroke="#0b6e6a80" fill="#FFFA" />')).toEqual(["#0b6e6a80", "#FFFA"]);
    expect(found("color: #8c95b0;")).toEqual(["#8c95b0"]);
    expect(found('<a href="#add">Add</a> <Link href={`#bed`} /> /family/children#ace &#123; SS-186 #privacy')).toEqual([]);
  });

  it.each(guarded)("%s has none", (dir) => {
    const files = sourceFiles(join(root, dir));
    expect(files.length).toBeGreaterThan(0);
    const hits = files.flatMap((file) =>
      readFileSync(file, "utf8")
        .split("\n")
        .flatMap((line, i) => (line.match(hexColour) ?? []).map((hex) => `${relative(root, file)}:${i + 1} ${hex}`)),
    );
    expect(hits, "Use a colour token from globals.css (docs/skins.md) instead of a hex").toEqual([]);
  });
});
