import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

// The two skins (SS-185, docs/skins.md): which route groups get the grown-up
// look, that child-facing groups never do, and that the grown-up values keep
// to the accessibility floor (WCAG 2.2 target size, 1.4.11 contrast).

const css = readFileSync(join(__dirname, "globals.css"), "utf8");

const declarations = (block: string) => [...block.matchAll(/(--[a-z-]+):\s*([^;]+);/g)].map((m) => [m[1] ?? "", (m[2] ?? "").trim()] as const);

const grownUpRule = css.match(/((?:\[data-(?:route-group|skin)="[a-z-]+"\],?\s*)+)\{([^}]*)\}/);
// A grown-up screen inside a kid route group (SS-187) opts in with data-skin.
const scopes = [...(grownUpRule?.[1] ?? "").matchAll(/\[data-skin="([a-z-]+)"\]/g)].map((m) => m[1]);
const selectors = [...(grownUpRule?.[1] ?? "").matchAll(/\[data-route-group="([a-z]+)"\]/g)].map((m) => m[1]);
const grownUp = new Map(declarations(grownUpRule?.[2] ?? ""));
const kid = new Map([...css.matchAll(/@theme static \{([^}]*)\}|:root \{([^}]*)\}/g)].flatMap((m) => declarations(m[1] ?? m[2] ?? "")));

const px = (value: string | undefined) => (value?.endsWith("rem") ? parseFloat(value) * 16 : parseFloat(value ?? "NaN"));

function luminance(hex: string): number {
  const channel = (i: number) => {
    const v = parseInt(hex.slice(i, i + 2), 16) / 255;
    return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(1) + 0.7152 * channel(3) + 0.0722 * channel(5);
}
function contrast(a: string, b: string): number {
  const la = luminance(a);
  const lb = luminance(b);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

describe("skins", () => {
  it("gives the grown-up skin to the parent, account, marketing and staff groups only", () => {
    expect([...selectors].sort()).toEqual(["account", "admin", "marketing", "parent", "staff"]);
    expect(selectors).not.toContain("kids");
    expect(selectors).not.toContain("editor");
  });

  it("gives the same skin to a data-skin=\"grown-up\" subtree, and has no other scoped skin", () => {
    expect(scopes).toEqual(["grown-up"]);
    // One rule sets every variable, so a scoped screen can't drift from the grown-up groups.
    expect(css.match(/\[data-skin=/g)).toHaveLength(1);
    expect(css.match(/--spacing-control:/g)).toHaveLength(2);
  });

  it("keeps the kid values as the default: 48 px controls, 2 px borders, bold, marigold focus", () => {
    expect(px(kid.get("--spacing-control"))).toBe(48);
    expect(px(kid.get("--radius-card"))).toBe(16);
    expect(px(kid.get("--radius-control"))).toBe(16);
    expect(px(kid.get("--radius-field"))).toBe(12);
    expect(kid.get("--border-card")).toBe("2px");
    expect(kid.get("--font-weight-strong")).toBe("700");
    expect(kid.get("--color-ground")).toBe("#fff4e2");
    expect(kid.get("--color-focus")).toBe("#f4b23e");
  });

  it("overrides every skin variable for grown-ups: 8 px corners, 1 px borders, semibold", () => {
    expect(kid.size).toBe(8);
    for (const name of kid.keys()) expect(grownUp.has(name), name).toBe(true);
    expect(px(grownUp.get("--radius-card"))).toBe(8);
    expect(px(grownUp.get("--radius-control"))).toBe(8);
    expect(px(grownUp.get("--radius-field"))).toBe(8);
    expect(grownUp.get("--border-card")).toBe("1px");
    expect(grownUp.get("--font-weight-strong")).toBe("600");
  });

  it("keeps grown-up controls 40–44 px tall, above the WCAG 2.2 target size of 24 px", () => {
    const height = px(grownUp.get("--spacing-control"));
    expect(height).toBeGreaterThanOrEqual(40);
    expect(height).toBeLessThanOrEqual(44);
  });

  it("keeps field borders and the focus outline at 3:1 or more on the grown-up ground", () => {
    const ground = grownUp.get("--color-ground") ?? "";
    expect(ground).toBe("#ffffff");
    expect(contrast(grownUp.get("--color-field") ?? "", ground)).toBeGreaterThanOrEqual(3);
    expect(contrast(grownUp.get("--color-focus") ?? "", ground)).toBeGreaterThanOrEqual(3);
  });
});
