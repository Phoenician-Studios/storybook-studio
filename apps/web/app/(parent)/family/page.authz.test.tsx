import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

// Route authorization test for /family (SS-60, SS-61): the placeholder
// bookshelf reads the family's consent status through the policy layer, for
// the session's own family, and points a family without consent to /consent.
// Synthetic data only.

const currentParent = vi.fn();
const getConsentStatus = vi.fn();
const db = { synthetic: true };
vi.mock("@/lib/auth", () => ({ currentParent: () => currentParent() }));
vi.mock("@/lib/bindings", () => ({ getBindings: async () => ({ db, appEnv: "local" }) }));
vi.mock("@/components/account/SignOutButton", () => ({ SignOutButton: () => null }));
vi.mock("@storybook-studio/db/access", async (original) => ({
  ...(await original<typeof import("@storybook-studio/db/access")>()),
  getConsentStatus: (...args: unknown[]) => getConsentStatus(...args),
}));

class Redirected extends Error {
  constructor(readonly to: string) {
    super(`redirect ${to}`);
  }
}
vi.mock("next/navigation", () => ({
  redirect: (to: string) => {
    throw new Redirected(to);
  },
}));

const { AccessDeniedError } = await import("@storybook-studio/db/access");
const { default: Page } = await import("./page");

const parentA = { kind: "parent", parentUserId: "parent-a", familyId: "fam-a", grownUpPinVerified: false } as const;
const params = (consent?: string) => ({ searchParams: Promise.resolve(consent ? { consent } : {}) });

beforeEach(() => {
  currentParent.mockReset();
  getConsentStatus.mockReset();
});

describe("/family", () => {
  it("allowed: a family without consent is pointed to the notice and consent step", async () => {
    currentParent.mockResolvedValue(parentA);
    getConsentStatus.mockResolvedValue({ vpc: null, granted: [] });
    const html = renderToStaticMarkup(await Page(params()));
    expect(getConsentStatus).toHaveBeenCalledWith({ db, actor: parentA }, "fam-a");
    expect(html).toContain('href="/consent"');
    expect(html).not.toContain("Start kid mode");
  });

  it("allowed: a family with consent sees the confirmation and no consent prompt", async () => {
    currentParent.mockResolvedValue(parentA);
    getConsentStatus.mockResolvedValue({ vpc: { method: "local_test", noticeVersion: "n", recordedAt: new Date(0) }, granted: ["vpc"] });
    const html = renderToStaticMarkup(await Page(params("recorded")));
    expect(html).toContain("consent is recorded");
    expect(html).not.toContain('href="/consent"');
    // SS-64: the parent can hand the device to a child once VPC is on record.
    expect(html).toContain("Start kid mode");
  });

  it("denied: anyone without a verified session goes to sign-in", async () => {
    currentParent.mockResolvedValue(null);
    await expect(Page(params())).rejects.toEqual(new Redirected("/sign-in"));
    expect(getConsentStatus).not.toHaveBeenCalled();
  });

  it("cross-family: reads only the session's family, and a policy denial renders nothing", async () => {
    const parentB = { ...parentA, parentUserId: "parent-b", familyId: "fam-b" };
    currentParent.mockResolvedValue(parentB);
    getConsentStatus.mockRejectedValue(new AccessDeniedError("outside_family"));
    await expect(Page(params())).rejects.toBeInstanceOf(AccessDeniedError);
    expect(getConsentStatus).toHaveBeenCalledWith({ db, actor: parentB }, "fam-b");
  });
});
