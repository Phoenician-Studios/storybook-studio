import { describe, expect, it } from "vitest";
import { cspKindFor, needsFullLoad, turnstilePaths } from "./cspRoutes";

describe("cspKindFor", () => {
  it.each(turnstilePaths)("gives %s the Turnstile policy", (path) => {
    expect(cspKindFor(path)).toBe("turnstile");
  });

  it.each(["/", "/kids", "/kids/home", "/books/b1/pages/1", "/family", "/sign-in/extra", "/admin/review"])(
    "gives %s the strict policy",
    (path) => {
      expect(cspKindFor(path)).toBe("strict");
    },
  );
});

describe("needsFullLoad", () => {
  it("is true from a strict document to a sign-in page (Turnstile would be blocked)", () => {
    expect(needsFullLoad("/kids", "/sign-in")).toBe(true);
    expect(needsFullLoad("/family", "/sign-in")).toBe(true);
    expect(needsFullLoad("/admin/account", "/admin/sign-in")).toBe(true);
  });

  it("is true from a sign-in document to a child screen (it must run under the strict policy)", () => {
    expect(needsFullLoad("/sign-in", "/kids")).toBe(true);
    expect(needsFullLoad("/sign-in", "/family")).toBe(true);
  });

  it("is false within the same policy", () => {
    expect(needsFullLoad("/sign-in", "/sign-up")).toBe(false);
    expect(needsFullLoad("/kids", "/books/b1/plan")).toBe(false);
  });
});
