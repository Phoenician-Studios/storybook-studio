import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

// Route authorization test for /family/children (SS-63): the page lists the
// session's own family's children and shows the add form only once the family
// has verifiable parental consent. Everything goes through the policy layer.
// Synthetic data only.

const currentParent = vi.fn();
const getConsentStatus = vi.fn();
const listChildProfiles = vi.fn();
const db = { synthetic: true };
vi.mock("@/lib/auth", () => ({ currentParent: () => currentParent() }));
vi.mock("@/lib/bindings", () => ({ getBindings: async () => ({ db, appEnv: "local" }) }));
vi.mock("@/lib/children/actions", () => ({ createChildProfileAction: async () => undefined }));
vi.mock("@storybook-studio/db/access", async (original) => ({
  ...(await original<typeof import("@storybook-studio/db/access")>()),
  getConsentStatus: (...args: unknown[]) => getConsentStatus(...args),
  listChildProfiles: (...args: unknown[]) => listChildProfiles(...args),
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
const params = (query: Record<string, string> = {}) => ({ searchParams: Promise.resolve(query) });
const withVpc = { vpc: { method: "local_test", noticeVersion: "n", recordedAt: new Date(0) }, granted: ["vpc"] };
const kidA = { id: "child-a", familyId: "fam-a", nickname: "Kid A", ageBand: "5-8", avatar: "avatar-fox", aiLevel: "light" };

beforeEach(() => {
  currentParent.mockReset();
  getConsentStatus.mockReset();
  listChildProfiles.mockReset();
});

describe("/family/children", () => {
  it("allowed: a family with consent sees its children (mode and AI level) and the add form", async () => {
    currentParent.mockResolvedValue(parentA);
    getConsentStatus.mockResolvedValue(withVpc);
    listChildProfiles.mockResolvedValue([kidA]);
    const html = renderToStaticMarkup(await Page(params()));
    expect(listChildProfiles).toHaveBeenCalledWith({ db, actor: parentA }, "fam-a");
    expect(html).toContain("Kid A");
    expect(html).toContain("Junior");
    expect(html).toMatch(/AI help:.*Light/);
    expect(html).toContain('name="nickname"');
    for (const level of ["off", "light", "full"]) expect(html).toContain(`name="aiLevel" value="${level}"`);
    // No AI level is pre-selected: the parent chooses one.
    expect(html).not.toMatch(/name="aiLevel"[^>]*checked/);
    // Only the minimal fields: nothing that asks for an email, birthday, surname or photo.
    expect(html).not.toMatch(/type="(email|date|file)"/);
    expect(html).not.toMatch(/name="(email|birthday|surname|photo)"/);
  });

  it("denied: a family without consent gets no form, only the way to consent", async () => {
    currentParent.mockResolvedValue(parentA);
    getConsentStatus.mockResolvedValue({ vpc: null, granted: [] });
    listChildProfiles.mockResolvedValue([]);
    const html = renderToStaticMarkup(await Page(params()));
    expect(html).not.toContain('name="nickname"');
    expect(html).toContain('href="/consent"');
  });

  it("denied: anyone without a verified session goes to sign-in", async () => {
    currentParent.mockResolvedValue(null);
    await expect(Page(params())).rejects.toEqual(new Redirected("/sign-in"));
    expect(listChildProfiles).not.toHaveBeenCalled();
  });

  it("cross-family: reads only the session's family, and a policy denial renders nothing", async () => {
    const parentB = { ...parentA, parentUserId: "parent-b", familyId: "fam-b" };
    currentParent.mockResolvedValue(parentB);
    getConsentStatus.mockResolvedValue(withVpc);
    listChildProfiles.mockRejectedValue(new AccessDeniedError("outside_family"));
    await expect(Page(params())).rejects.toBeInstanceOf(AccessDeniedError);
    expect(listChildProfiles).toHaveBeenCalledWith({ db, actor: parentB }, "fam-b");
  });

  it("shows a known error message and nothing from the query string", async () => {
    currentParent.mockResolvedValue(parentA);
    getConsentStatus.mockResolvedValue(withVpc);
    listChildProfiles.mockResolvedValue([]);
    const html = renderToStaticMarkup(await Page(params({ error: "<script>x</script>" })));
    expect(html).not.toContain("<script>x");
    expect(html).toContain("couldn’t add that profile");
  });
});
