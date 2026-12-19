import { describe, expect, it } from "vitest";
import { cspKindFor, needsFullLoad, turnstilePaths } from "./cspRoutes";

describe("cspKindFor", () => {
  it.each(turnstilePaths)("gives %s the Turnstile policy", (path) => {
    expect(cspKindFor(path)).toBe("turnstile");
  });

  it("gives the landing page the Turnstile policy for its waitlist form, and no other marketing page (SS-45)", () => {
    expect(turnstilePaths).toEqual(["/", "/sign-up", "/sign-in", "/admin/sign-in"]);
    for (const path of ["/privacy", "/waitlist/confirm", "/waitlist/leave", "/account-deleted"]) expect(cspKindFor(path)).toBe("strict");
  });

  it.each(["/kids", "/kids/home", "/books/b1/pages/1", "/family", "/sign-in/extra", "/admin/review"])(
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

  it("is true between the landing page and every strict page, child screens included (SS-45)", () => {
    expect(needsFullLoad("/", "/kids")).toBe(true);
    expect(needsFullLoad("/", "/privacy")).toBe(true);
    expect(needsFullLoad("/waitlist/confirm", "/")).toBe(true);
    expect(needsFullLoad("/kids/home", "/")).toBe(true);
  });

  it("is false within the same policy", () => {
    expect(needsFullLoad("/sign-in", "/sign-up")).toBe(false);
    expect(needsFullLoad("/kids", "/books/b1/plan")).toBe(false);
  });
});
