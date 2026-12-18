// @vitest-environment jsdom
import { cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// SS-119: a client-side navigation keeps the CSP of the page the document
// was loaded on, so the boundary reloads when the policy must change.

let pathname = "/kids";
vi.mock("next/navigation", () => ({ usePathname: () => pathname }));

const { CspBoundary, loadedDocumentPathname } = await import("./CspBoundary");

const replace = vi.fn();
let loadedUrl: string | null = "http://localhost:3000/kids";

beforeEach(() => {
  replace.mockReset();
  vi.spyOn(performance, "getEntriesByType").mockImplementation(() =>
    (loadedUrl === null ? [] : [{ name: loadedUrl }]) as unknown as PerformanceEntryList,
  );
  vi.stubGlobal("location", { href: "http://localhost:3000/current", replace });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("CspBoundary", () => {
  it("does nothing when the page needs the policy the document was loaded with", () => {
    loadedUrl = "http://localhost:3000/kids";
    pathname = "/books/b1/pages/1";
    render(<CspBoundary />);
    expect(replace).not.toHaveBeenCalled();
  });

  it("reloads a sign-in page reached from a strict document, so Turnstile can load", () => {
    loadedUrl = "http://localhost:3000/kids";
    pathname = "/sign-in";
    render(<CspBoundary />);
    expect(replace).toHaveBeenCalledWith("http://localhost:3000/current");
  });

  it("reloads a child screen reached from a sign-in document, so it runs under the strict policy", () => {
    loadedUrl = "http://localhost:3000/sign-in?next=1";
    pathname = "/kids";
    render(<CspBoundary />);
    expect(replace).toHaveBeenCalledTimes(1);
  });

  it("does nothing when the browser doesn't report the loaded document", () => {
    loadedUrl = null;
    pathname = "/sign-in";
    render(<CspBoundary />);
    expect(replace).not.toHaveBeenCalled();
    expect(loadedDocumentPathname()).toBeNull();
  });
});
