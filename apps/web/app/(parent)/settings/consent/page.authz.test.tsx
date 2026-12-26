import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

// Route authorization test for /settings/consent (SS-61): the consent record
// and the withdraw form, for the signed-in parent's own family only. The
// data-access rules are tested in packages/db/test/access/consent.authz.test.ts.
// Synthetic data only.

const currentParent = vi.fn();
const getGrownUpPinStatus = vi.fn();
const getConsentStatus = vi.fn();
const listConsentHistory = vi.fn();
const db = { synthetic: true };
vi.mock("@/lib/auth", () => ({ currentParent: () => currentParent() }));
vi.mock("@/lib/bindings", () => ({ getBindings: async () => ({ db, appEnv: "local" }) }));
vi.mock("@/lib/consent/actions", () => ({ revokeParentalConsentAction: async () => undefined, setSeparateConsentAction: async () => undefined, saveSeparateConsentAction: async () => "saved" }));
vi.mock("@/lib/grownUp/actions", () => ({ unlockGrownUpAction: async () => undefined }));
vi.mock("@storybook-studio/db/access", async (original) => ({
  ...(await original<typeof import("@storybook-studio/db/access")>()),
  getGrownUpPinStatus: (...args: unknown[]) => getGrownUpPinStatus(...args),
  getConsentStatus: (...args: unknown[]) => getConsentStatus(...args),
  listConsentHistory: (...args: unknown[]) => listConsentHistory(...args),
}));

class Redirected extends Error {
  constructor(readonly to: string) {
    super(`redirect ${to}`);
  }
}
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: () => undefined }),
  redirect: (to: string) => {
    throw new Redirected(to);
  },
}));

const { AccessDeniedError } = await import("@storybook-studio/db/access");
const { default: Page } = await import("./page");

const parentA = { kind: "parent", parentUserId: "parent-a", familyId: "fam-a", grownUpPinVerified: false } as const;
const params = (p: { error?: string; revoked?: string; saved?: string; toggleError?: string; pinError?: string } = {}) => ({ searchParams: Promise.resolve(p) });
const granted = {
  vpc: { method: "local_test", noticeVersion: "direct-notice-test", recordedAt: new Date(0) },
  granted: ["vpc"],
};

beforeEach(() => {
  currentParent.mockReset();
  getGrownUpPinStatus.mockReset();
  // The grown-up PIN is set and the gate is open, unless a test says otherwise (SS-65).
  getGrownUpPinStatus.mockResolvedValue({ isSet: true, unlocked: true });
  getConsentStatus.mockReset();
  listConsentHistory.mockReset();
  getConsentStatus.mockResolvedValue(granted);
  listConsentHistory.mockResolvedValue([
    { id: "c1", purpose: "vpc", action: "granted", method: "local_test", noticeVersion: "direct-notice-test", recordedAt: new Date(0) },
  ]);
});

describe("/settings/consent", () => {
  it("allowed: shows the parent's own consent record (method, time, notice) and the withdraw form", async () => {
    currentParent.mockResolvedValue(parentA);
    const html = renderToStaticMarkup(await Page(params()));
    expect(getConsentStatus).toHaveBeenCalledWith({ db, actor: parentA }, "fam-a");
    expect(listConsentHistory).toHaveBeenCalledWith({ db, actor: parentA }, "fam-a");
    expect(html).toContain("Test check (not a real verification)");
    expect(html).toContain("direct-notice-test");
    expect(html).toContain('name="confirmRevoke"');
  });

  it("renders one toggle per separate-consent purpose, all off by default, never bundled (SS-62)", async () => {
    currentParent.mockResolvedValue(parentA);
    const { separateConsentToggles } = await import("@storybook-studio/policy");
    const html = renderToStaticMarkup(await Page(params()));
    for (const toggle of separateConsentToggles) {
      expect(html).toContain(`name="purpose" value="${toggle.purpose}"`);
    }
    expect(html.match(/aria-pressed="false"/g)?.length).toBe(separateConsentToggles.length);
    expect(html).not.toContain('aria-pressed="true"');
    expect(html).not.toContain('value="vpc"');
  });

  it("shows a granted toggle as on, offering to turn it off", async () => {
    currentParent.mockResolvedValue(parentA);
    getConsentStatus.mockResolvedValue({ ...granted, granted: ["vpc", "narration"] });
    const html = renderToStaticMarkup(await Page(params({ saved: "1" })));
    expect(html.match(/aria-pressed="true"/g)?.length).toBe(1);
    expect(html).toContain('name="purpose" value="narration"/><input type="hidden" name="value" value="off"/>');
    expect(html).toContain("Saved.");
  });

  it("without VPC, every toggle is off and locked", async () => {
    currentParent.mockResolvedValue(parentA);
    getConsentStatus.mockResolvedValue({ vpc: null, granted: [] });
    const html = renderToStaticMarkup(await Page(params({ toggleError: "vpc" })));
    expect(html).not.toContain('aria-pressed="true"');
    expect(html).toContain("disabled");
    expect(html).toContain("Give parental consent first.");
  });

  it("denied: without the grown-up PIN the toggles are locked and there is no withdraw form, only the PIN gate (SS-65)", async () => {
    currentParent.mockResolvedValue(parentA);
    getConsentStatus.mockResolvedValue({ ...granted, granted: ["vpc", "narration"] });
    getGrownUpPinStatus.mockResolvedValue({ isSet: true, unlocked: false });
    const html = renderToStaticMarkup(await Page(params({ pinError: "locked" })));
    expect(html).toContain("Enter your grown-up PIN");
    expect(html).toContain('name="next" value="/settings/consent"');
    expect(html).toContain("Too many tries");
    expect(html).not.toContain('name="confirmRevoke"');
    const { separateConsentToggles } = await import("@storybook-studio/policy");
    expect(html.match(/disabled=""/g)?.length).toBe(separateConsentToggles.length);
    // The record itself stays readable.
    expect(html).toContain("Test check (not a real verification)");
  });

  it("after a withdrawal, shows when the children's data will be deleted (SS-66)", async () => {
    currentParent.mockResolvedValue(parentA);
    getConsentStatus.mockResolvedValue({ vpc: null, granted: [], pendingDeletion: new Date(Date.UTC(2027, 0, 13)) });
    const html = renderToStaticMarkup(await Page(params({ revoked: "1" })));
    expect(html).toContain("will be deleted on");
    expect(html).toContain("we’ll delete all of it in 30");
    expect(html).toContain('href="/settings/privacy"');
  });

  it("with no consent, offers the notice instead of a withdraw form", async () => {
    currentParent.mockResolvedValue(parentA);
    getConsentStatus.mockResolvedValue({ vpc: null, granted: [] });
    const html = renderToStaticMarkup(await Page(params({ revoked: "1" })));
    expect(html).toContain('href="/consent"');
    expect(html).not.toContain('name="confirmRevoke"');
    expect(html).toContain("Consent withdrawn");
  });

  it("denied: anyone without a verified session goes to sign-in, without reading consent", async () => {
    currentParent.mockResolvedValue(null);
    await expect(Page(params())).rejects.toEqual(new Redirected("/sign-in"));
    expect(getConsentStatus).not.toHaveBeenCalled();
    expect(listConsentHistory).not.toHaveBeenCalled();
  });

  it("cross-family: reads only the session's family, and a policy denial renders nothing", async () => {
    const parentB = { ...parentA, parentUserId: "parent-b", familyId: "fam-b" };
    currentParent.mockResolvedValue(parentB);
    await Page(params());
    expect(listConsentHistory).toHaveBeenCalledWith({ db, actor: parentB }, "fam-b");
    getConsentStatus.mockRejectedValue(new AccessDeniedError("outside_family"));
    await expect(Page(params())).rejects.toBeInstanceOf(AccessDeniedError);
  });
});
