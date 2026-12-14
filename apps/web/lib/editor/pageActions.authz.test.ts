import { beforeEach, describe, expect, it, vi } from "vitest";

// Authorization test for the page server actions (SS-70). The actor always
// comes from the verified session (the kid-mode child first, else the
// parent), never from the input; the data-access layer checks `page.update`
// (tested against a local D1 in packages/db access.authz). Refusals come back
// as one generic outcome. Synthetic data only.

const currentChild = vi.fn();
const currentParent = vi.fn();
const updatePageText = vi.fn();
const updatePageLayout = vi.fn();
const log = vi.fn();
const db = { synthetic: true };
vi.mock("@/lib/auth", () => ({ currentChild: () => currentChild(), currentParent: () => currentParent() }));
vi.mock("@/lib/bindings", () => ({ getBindings: async () => ({ db, appEnv: "local" }) }));
vi.mock("@/lib/log", () => ({ serverLog: { log: (...args: unknown[]) => log(...args) }, errorName: (e: unknown) => (e instanceof Error ? e.name : "unknown") }));
vi.mock("@storybook-studio/db/access", async (original) => ({
  ...(await original<typeof import("@storybook-studio/db/access")>()),
  updatePageText: (...args: unknown[]) => updatePageText(...args),
  updatePageLayout: (...args: unknown[]) => updatePageLayout(...args),
}));

const { AccessDeniedError } = await import("@storybook-studio/db/access");
const { savePageLayoutAction, savePageTextAction } = await import("./pageActions");

const childA = { kind: "child", childProfileId: "child-a", familyId: "fam-a", parentUserId: "parent-a" } as const;
const parentA = { kind: "parent", parentUserId: "parent-a", familyId: "fam-a", grownUpPinVerified: false } as const;
const parentC = { kind: "parent", parentUserId: "parent-c", familyId: "fam-c", grownUpPinVerified: false } as const;

beforeEach(() => {
  for (const fn of [currentChild, currentParent, updatePageText, updatePageLayout, log]) fn.mockReset();
  currentChild.mockResolvedValue(null);
  currentParent.mockResolvedValue(null);
});

describe("savePageTextAction", () => {
  it("allowed: saves the words exactly as written, as the kid-mode child, and passes on the personal-info check", async () => {
    currentChild.mockResolvedValue(childA);
    currentParent.mockResolvedValue(parentA);
    updatePageText.mockResolvedValue({ textCheck: { personalInfo: true } });
    expect(await savePageTextAction({ pageId: "page-1", text: "  Pip teh dragon " })).toEqual({ ok: true, personalInfo: true });
    expect(updatePageText).toHaveBeenCalledWith({ db, actor: childA }, "page-1", "  Pip teh dragon ");
  });

  it("denied: signed out saves nothing", async () => {
    expect(await savePageTextAction({ pageId: "page-1", text: "x" })).toEqual({ ok: false, reason: "signed_out" });
    expect(updatePageText).not.toHaveBeenCalled();
  });

  it("cross-family: the policy refusal comes back generic", async () => {
    currentParent.mockResolvedValue(parentC);
    updatePageText.mockRejectedValue(new AccessDeniedError("outside_family"));
    expect(await savePageTextAction({ pageId: "page-1", text: "x" })).toEqual({ ok: false, reason: "failed" });
    expect(log).toHaveBeenCalledWith("warn", "page.text_refused", { error: "AccessDeniedError" });
  });

  it("refuses bad input before reading the session", async () => {
    for (const input of [{ pageId: "page-1", text: "x".repeat(2001) }, { pageId: "page-1", text: "x", actor: parentA }, { pageId: "", text: "x" }, null]) {
      expect(await savePageTextAction(input)).toEqual({ ok: false, reason: "failed" });
    }
    expect(currentChild).not.toHaveBeenCalled();
  });
});

describe("savePageLayoutAction", () => {
  it("allowed: saves the layout as the session's child", async () => {
    currentChild.mockResolvedValue(childA);
    updatePageLayout.mockResolvedValue({});
    expect(await savePageLayoutAction({ pageId: "page-1", layout: "text_only" })).toEqual({ ok: true });
    expect(updatePageLayout).toHaveBeenCalledWith({ db, actor: childA }, "page-1", "text_only");
  });

  it("denied and cross-family: generic failure, and an unknown layout never reaches the data layer", async () => {
    expect(await savePageLayoutAction({ pageId: "page-1", layout: "text_only" })).toEqual({ ok: false, reason: "signed_out" });
    currentParent.mockResolvedValue(parentC);
    updatePageLayout.mockRejectedValue(new AccessDeniedError("outside_family"));
    expect(await savePageLayoutAction({ pageId: "page-1", layout: "text_only" })).toEqual({ ok: false, reason: "failed" });
    updatePageLayout.mockReset();
    expect(await savePageLayoutAction({ pageId: "page-1", layout: "sideways" })).toEqual({ ok: false, reason: "failed" });
    expect(updatePageLayout).not.toHaveBeenCalled();
  });
});
