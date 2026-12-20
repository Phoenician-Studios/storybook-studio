import { beforeEach, describe, expect, it, vi } from "vitest";

// Authorization test for the cover designer's server action (SS-91). The
// actor always comes from the verified session (the kid-mode child first,
// else the parent), never from the input; the data-access layer decides
// (own family, may change the book, VPC) and is tested against a local D1 in
// packages/db/test/access/storyText.authz.test.ts. Refusals come back as one
// generic outcome. Synthetic data only.

const currentChild = vi.fn();
const currentParent = vi.fn();
const updateCoverText = vi.fn();
const setBookTheme = vi.fn();
const log = vi.fn();
const db = { synthetic: true };
vi.mock("@/lib/auth", () => ({ currentChild: () => currentChild(), currentParent: () => currentParent() }));
vi.mock("@/lib/bindings", () => ({ getBindings: async () => ({ db, appEnv: "local" }) }));
vi.mock("@/lib/log", () => ({ serverLog: { log: (...args: unknown[]) => log(...args) }, errorName: (e: unknown) => (e instanceof Error ? e.name : "unknown") }));
vi.mock("@storybook-studio/db/access", async (original) => ({
  ...(await original<typeof import("@storybook-studio/db/access")>()),
  updateCoverText: (...args: unknown[]) => updateCoverText(...args),
  setBookTheme: (...args: unknown[]) => setBookTheme(...args),
}));

const { AccessDeniedError, InvalidInputError } = await import("@storybook-studio/db/access");
const { saveCoverTextAction, saveCoverThemeAction } = await import("./actions");

const childA = { kind: "child", childProfileId: "child-a", familyId: "fam-a", parentUserId: "parent-a" } as const;
const parentA = { kind: "parent", parentUserId: "parent-a", familyId: "fam-a", grownUpPinVerified: false } as const;
const input = { bookId: "book-a", title: "  Pip teh Brave ", backBlurb: "A made-up blurb.", dedication: "For Testgran" };
const saved = (personalInfo: boolean) => ({ bookId: "book-a", title: input.title, backBlurb: input.backBlurb, dedication: input.dedication, textCheck: { personalInfo } });

beforeEach(() => {
  for (const fn of [currentChild, currentParent, updateCoverText, setBookTheme, log]) fn.mockReset();
  currentChild.mockResolvedValue(null);
  currentParent.mockResolvedValue(null);
});

describe("saveCoverTextAction", () => {
  it("allowed: the kid-mode child saves the cover's words exactly as written, as that child", async () => {
    currentChild.mockResolvedValue(childA);
    currentParent.mockResolvedValue(parentA);
    updateCoverText.mockResolvedValue(saved(false));
    expect(await saveCoverTextAction(input)).toEqual({ ok: true, personalInfo: false });
    expect(updateCoverText).toHaveBeenCalledWith({ db, actor: childA }, "book-a", { title: input.title, backBlurb: input.backBlurb, dedication: input.dedication });
  });

  it("allowed: a parent saves, and hears when the filter found personal information", async () => {
    currentParent.mockResolvedValue(parentA);
    updateCoverText.mockResolvedValue(saved(true));
    expect(await saveCoverTextAction({ ...input, dedication: "Call 555-010-0199" })).toEqual({ ok: true, personalInfo: true });
    expect(updateCoverText.mock.calls[0]?.[0]).toEqual({ db, actor: parentA });
  });

  it("denied: no session saves nothing", async () => {
    expect(await saveCoverTextAction(input)).toEqual({ ok: false, reason: "signed_out" });
    expect(updateCoverText).not.toHaveBeenCalled();
  });

  it("denied: bad input (an actor in the input, too long a title) is refused before the session is read", async () => {
    currentParent.mockResolvedValue(parentA);
    expect(await saveCoverTextAction({ ...input, actor: parentA })).toEqual({ ok: false, reason: "failed" });
    expect(await saveCoverTextAction({ ...input, title: "x".repeat(121) })).toEqual({ ok: false, reason: "failed" });
    expect(await saveCoverTextAction(null)).toEqual({ ok: false, reason: "failed" });
    expect(updateCoverText).not.toHaveBeenCalled();
  });

  it("denied: a policy or input refusal comes back generic, logging only the error name", async () => {
    currentChild.mockResolvedValue(childA);
    updateCoverText.mockRejectedValueOnce(new AccessDeniedError("not_a_contributor"));
    expect(await saveCoverTextAction(input)).toEqual({ ok: false, reason: "failed" });
    updateCoverText.mockRejectedValueOnce(new InvalidInputError("title"));
    expect(await saveCoverTextAction(input)).toEqual({ ok: false, reason: "failed" });
    expect(log).toHaveBeenCalledWith("warn", "cover.save_refused", { error: "AccessDeniedError" });
    expect(JSON.stringify(log.mock.calls)).not.toContain("Pip");
  });

  it("cross-family: another family's book is refused generically", async () => {
    currentParent.mockResolvedValue({ ...parentA, parentUserId: "parent-c", familyId: "fam-c" });
    updateCoverText.mockRejectedValue(new AccessDeniedError("outside_family"));
    expect(await saveCoverTextAction(input)).toEqual({ ok: false, reason: "failed" });
  });
});

describe("saveCoverThemeAction (SS-200)", () => {
  it("allowed: the kid-mode child saves the theme, as that child", async () => {
    currentChild.mockResolvedValue(childA);
    currentParent.mockResolvedValue(parentA);
    setBookTheme.mockResolvedValue({ bookId: "book-a", themeId: "meadow" });
    expect(await saveCoverThemeAction({ bookId: "book-a", themeId: "meadow" })).toEqual({ ok: true });
    expect(setBookTheme).toHaveBeenCalledWith({ db, actor: childA }, "book-a", "meadow");
  });

  it("allowed: a parent saves it", async () => {
    currentParent.mockResolvedValue(parentA);
    setBookTheme.mockResolvedValue({ bookId: "book-a", themeId: "berry" });
    expect(await saveCoverThemeAction({ bookId: "book-a", themeId: "berry" })).toEqual({ ok: true });
    expect(setBookTheme.mock.calls[0]?.[0]).toEqual({ db, actor: parentA });
  });

  it("denied: no session saves nothing", async () => {
    expect(await saveCoverThemeAction({ bookId: "book-a", themeId: "meadow" })).toEqual({ ok: false, reason: "signed_out" });
    expect(setBookTheme).not.toHaveBeenCalled();
  });

  it("denied: an unknown theme, extra fields or an actor in the input are refused before the session is read", async () => {
    currentParent.mockResolvedValue(parentA);
    for (const bad of [{ bookId: "book-a", themeId: "neon" }, { bookId: "book-a", themeId: "meadow", actor: parentA }, { bookId: "", themeId: "meadow" }, null]) {
      expect(await saveCoverThemeAction(bad)).toEqual({ ok: false, reason: "failed" });
    }
    expect(setBookTheme).not.toHaveBeenCalled();
  });

  it("denied and cross-family: a policy refusal comes back generic, logging only the error name", async () => {
    currentParent.mockResolvedValue({ ...parentA, parentUserId: "parent-c", familyId: "fam-c" });
    setBookTheme.mockRejectedValueOnce(new AccessDeniedError("outside_family"));
    expect(await saveCoverThemeAction({ bookId: "book-a", themeId: "meadow" })).toEqual({ ok: false, reason: "failed" });
    expect(log).toHaveBeenCalledWith("warn", "cover.theme_save_refused", { error: "AccessDeniedError" });
  });
});
