// @vitest-environment jsdom
import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

// The parent area's frame (SS-216): which section is marked, the settings
// menu, and book covers that stay the same. Synthetic data only.

let pathname = "/family";
vi.mock("next/navigation", () => ({ usePathname: () => pathname, useRouter: () => ({ replace: vi.fn(), refresh: vi.fn() }) }));

const { ParentHeader } = await import("./ParentHeader");
const { SettingsNav, sectionOf } = await import("./ParentNav");
const { coverClassFor } = await import("./BookCover");

afterEach(cleanup);

describe("ParentHeader", () => {
  it("links to every section, kid mode and sign out", () => {
    pathname = "/family";
    render(<ParentHeader />);
    const nav = screen.getByRole("navigation", { name: "Parent" });
    expect(within(nav).getAllByRole("link").map((l) => l.getAttribute("href"))).toEqual(["/family", "/family/children", "/settings/privacy", "/family#kid-mode"]);
    expect(within(nav).getByRole("link", { name: "Bookshelf" }).getAttribute("aria-current")).toBe("page");
    expect(screen.getByRole("link", { name: "Kid mode" }).getAttribute("href")).toBe("/family#kid-mode");
    expect(screen.getByRole("button", { name: "Sign out" })).toBeTruthy();
  });

  it("marks one section, also on the pages below it", () => {
    pathname = "/books/book-a/people";
    render(<ParentHeader />);
    const current = screen.getAllByRole("link").filter((l) => l.hasAttribute("aria-current"));
    expect(current.map((l) => [l.textContent, l.getAttribute("aria-current")])).toEqual([["Bookshelf", "true"]]);
  });

  it.each([
    ["/family", "bookshelf"],
    ["/books/book-a/share", "bookshelf"],
    ["/family/children", "children"],
    ["/settings/consent", "settings"],
    ["/consent", null],
  ])("%s is in %s", (path, section) => {
    expect(sectionOf(path)).toBe(section);
  });
});

describe("SettingsNav", () => {
  it("marks the settings page being shown", () => {
    pathname = "/settings/consent";
    render(<SettingsNav />);
    expect(screen.getAllByRole("link").filter((l) => l.getAttribute("aria-current") === "page").map((l) => l.textContent)).toEqual(["Your consent record"]);
  });
});

describe("BookCover", () => {
  it("gives a book the same cover every time, and uses more than one", () => {
    expect(coverClassFor("book-a")).toBe(coverClassFor("book-a"));
    expect(new Set(Array.from({ length: 30 }, (_, i) => coverClassFor(`book-${i}`))).size).toBe(5);
  });
});
