// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

// The logo (SS-222): every header shows the one shared file, named for a
// screen reader, and the file loads nothing from anywhere else.

vi.mock("next/navigation", () => ({ usePathname: () => "/family", useRouter: () => ({ replace: vi.fn(), refresh: vi.fn() }) }));

const { ParentHeader } = await import("../parent/ParentHeader");
const { AccountShell } = await import("../account/AccountShell");
const { GrownUpScreen } = await import("../grownUp/GrownUpScreen");
const { KidHeader } = await import("../kids/KidHeader");
const { Wordmark, MarketingFooter } = await import("../marketing/MarketingShell");

afterEach(cleanup);

describe("BrandLogo", () => {
  it.each([
    ["parent", <ParentHeader key="p" />],
    ["account", <AccountShell key="a">x</AccountShell>],
    ["grown-up", <GrownUpScreen key="g">x</GrownUpScreen>],
    ["kid", <KidHeader key="k" />],
    ["marketing", <Wordmark key="w" />],
    ["marketing footer", <MarketingFooter key="f" />],
  ])("is in the %s frame", (_name, frame) => {
    render(frame);
    expect(screen.getByRole("img", { name: "Storybook Studio" }).getAttribute("src")).toBe("/brand/logo.svg");
  });

  it("names the home link where the logo is one, and is not a link on a kid screen", () => {
    render(<ParentHeader />);
    expect(screen.getByRole("link", { name: "Storybook Studio" }).getAttribute("href")).toBe("/family");
    cleanup();
    render(<KidHeader />);
    expect(screen.queryByRole("link")).toBeNull();
  });

  it("is a self-contained drawing", () => {
    const svg = readFileSync(join(process.cwd(), "public/brand/logo.svg"), "utf8");
    expect(svg).toMatch(/^<svg /);
    expect(svg).not.toMatch(/<(script|image|text|style|use)\b|href=|url\(/);
  });
});
