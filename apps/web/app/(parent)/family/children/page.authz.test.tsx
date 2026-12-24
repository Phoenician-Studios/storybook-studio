import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

// Route authorization test for /family/children (SS-63): the page lists the
// session's own family's children and shows the add form only once the family
// has verifiable parental consent. Everything goes through the policy layer.
// Synthetic data only.

const currentParent = vi.fn();
const getGrownUpPinStatus = vi.fn();
const getConsentStatus = vi.fn();
const listChildProfiles = vi.fn();
const db = { synthetic: true };
vi.mock("@/lib/auth", () => ({ currentParent: () => currentParent() }));
vi.mock("@/lib/bindings", () => ({ getBindings: async () => ({ db, appEnv: "local" }) }));
vi.mock("@/lib/children/actions", () => ({ createChildProfileAction: async () => undefined }));
vi.mock("@/lib/grownUp/actions", () => ({ unlockGrownUpAction: async () => undefined }));
vi.mock("@storybook-studio/db/access", async (original) => ({
  ...(await original<typeof import("@storybook-studio/db/access")>()),
  getGrownUpPinStatus: (...args: unknown[]) => getGrownUpPinStatus(...args),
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
  getGrownUpPinStatus.mockReset();
  // The grown-up PIN is set and the gate is open, unless a test says otherwise (SS-65).
  getGrownUpPinStatus.mockResolvedValue({ isSet: true, unlocked: true });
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
    const addForm = html.slice(html.indexOf('id="add"'));
    const levelInputs = [...addForm.matchAll(/<input[^>]*name="aiLevel"[^>]*>/g)].map((m) => m[0]);
    expect(levelInputs.map((i) => /value="(\w+)"/.exec(i)?.[1])).toEqual(["off", "light", "full"]);
    // The add form starts at Off, the default for every age mode (SS-174); Light and Full aren't pre-selected or marked as paid.
    expect(levelInputs.filter((i) => /\bchecked/.test(i)).map((i) => /value="(\w+)"/.exec(i)?.[1])).toEqual(["off"]);
    expect(addForm).not.toMatch(/premium|upgrade|paid plan|subscribe/i);
    // Only the minimal fields: nothing that asks for an email, birthday, surname or photo.
    expect(html).not.toMatch(/type="(email|date|file)"/);
    expect(html).not.toMatch(/name="(email|birthday|surname|photo)"/);
  });

  it("links each child to their details page, and no longer holds their AI level (SS-232)", async () => {
    currentParent.mockResolvedValue({ ...parentA, grownUpPinVerified: true });
    getConsentStatus.mockResolvedValue(withVpc);
    listChildProfiles.mockResolvedValue([kidA]);
    const html = renderToStaticMarkup(await Page(params()));
    expect(html).toContain('href="/family/children/child-a"');
    expect(html).not.toContain('name="childProfileId"');
    // The family's AI helpers consent is off, so the add form says no helper runs yet (SS-220).
    expect(html).toContain("One more switch for Light and Full.");
  });

  it("denied: without the grown-up PIN there is no add form, so the child-PIN check can't be used to guess the PIN", async () => {
    currentParent.mockResolvedValue(parentA);
    getConsentStatus.mockResolvedValue(withVpc);
    listChildProfiles.mockResolvedValue([kidA]);
    getGrownUpPinStatus.mockResolvedValue({ isSet: true, unlocked: false });
    const html = renderToStaticMarkup(await Page(params({ open: "add", pinError: "wrong_pin" })));
    expect(html).toContain("Enter your grown-up PIN");
    expect(html).toContain('name="next" value="/family/children?open=add"');
    expect(html).toContain("isn’t your grown-up PIN");
    expect(html).not.toContain('name="nickname"');
  });

  it("a parent without a grown-up PIN is sent to set one first", async () => {
    currentParent.mockResolvedValue(parentA);
    getConsentStatus.mockResolvedValue(withVpc);
    listChildProfiles.mockResolvedValue([kidA]);
    getGrownUpPinStatus.mockResolvedValue({ isSet: false, unlocked: false });
    const html = renderToStaticMarkup(await Page(params()));
    expect(html).toContain('href="/settings/grown-up-pin?next=%2Ffamily%2Fchildren%3Fopen%3Dadd"');
    expect(html).not.toContain('name="childProfileId"');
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

  it("keeps the add form closed until the parent opens it or is sent to it (SS-225)", async () => {
    currentParent.mockResolvedValue(parentA);
    getConsentStatus.mockResolvedValue(withVpc);
    listChildProfiles.mockResolvedValue([kidA]);
    const addOpen = async (query: Record<string, string> = {}) => /<section [^>]*id="add"[^>]*><details[^>]* open=""/.test(renderToStaticMarkup(await Page(params(query))));
    expect(await addOpen()).toBe(false);
    expect(await addOpen({ added: "1" })).toBe(false);
    expect(await addOpen({ open: "anything-else" })).toBe(false);
    for (const [name, value] of [["open", "add"], ["error", "pin_mismatch"]] as const) expect(await addOpen({ [name]: value })).toBe(true);
    // No children yet: adding one is all there is to do.
    listChildProfiles.mockResolvedValue([]);
    expect(await addOpen()).toBe(true);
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
