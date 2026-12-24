import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

// Route authorization test for /family/children/[childId] (SS-232): the
// family's own parent sees the child and their AI level, and changes it only
// behind the grown-up PIN. Any other child is not found. Synthetic data only.

const currentParent = vi.fn();
const getGrownUpPinStatus = vi.fn();
const getConsentStatus = vi.fn();
const getChildProfile = vi.fn();
const db = { synthetic: true };
vi.mock("@/lib/auth", () => ({ currentParent: () => currentParent() }));
vi.mock("@/lib/bindings", () => ({ getBindings: async () => ({ db, appEnv: "local" }) }));
vi.mock("@/lib/children/actions", () => ({ setChildAiLevelAction: async () => undefined }));
vi.mock("@/lib/grownUp/actions", () => ({ unlockGrownUpAction: async () => undefined }));
vi.mock("@storybook-studio/db/access", async (original) => ({
  ...(await original<typeof import("@storybook-studio/db/access")>()),
  getGrownUpPinStatus: (...args: unknown[]) => getGrownUpPinStatus(...args),
  getConsentStatus: (...args: unknown[]) => getConsentStatus(...args),
  getChildProfile: (...args: unknown[]) => getChildProfile(...args),
}));

class Redirected extends Error {
  constructor(readonly to: string) {
    super(`redirect ${to}`);
  }
}
class NotFound extends Error {}
vi.mock("next/navigation", () => ({
  redirect: (to: string) => {
    throw new Redirected(to);
  },
  notFound: () => {
    throw new NotFound();
  },
}));

const { AccessDeniedError } = await import("@storybook-studio/db/access");
const { default: Page } = await import("./page");

const parentA = { kind: "parent", parentUserId: "parent-a", familyId: "fam-a", grownUpPinVerified: false } as const;
const props = (query: Record<string, string> = {}, childId = "child-a") => ({ params: Promise.resolve({ childId }), searchParams: Promise.resolve(query) });
const withVpc = { vpc: { method: "local_test", noticeVersion: "n", recordedAt: new Date(0) }, granted: ["vpc"] };
const kidA = { id: "child-a", familyId: "fam-a", nickname: "Kid A", ageBand: "5-8", avatar: "avatar-fox", aiLevel: "light" };

beforeEach(() => {
  currentParent.mockReset();
  getGrownUpPinStatus.mockReset();
  // The grown-up PIN is set and the gate is open, unless a test says otherwise (SS-65).
  getGrownUpPinStatus.mockResolvedValue({ isSet: true, unlocked: true });
  getConsentStatus.mockReset();
  getChildProfile.mockReset();
  currentParent.mockResolvedValue(parentA);
  getConsentStatus.mockResolvedValue(withVpc);
  getChildProfile.mockResolvedValue(kidA);
});

describe("/family/children/[childId]", () => {
  it("allowed: with the grown-up PIN, the parent sees the child and can change their AI level", async () => {
    const html = renderToStaticMarkup(await Page(props({ aiSaved: "1" })));
    expect(getChildProfile).toHaveBeenCalledWith({ db, actor: parentA }, "child-a");
    expect(html).toContain("Kid A");
    expect(html).toContain("Junior");
    expect(html).toContain('name="childProfileId" value="child-a"');
    const levels = [...html.matchAll(/<input[^>]*name="aiLevel"[^>]*>/g)].map((m) => m[0]);
    expect(levels.map((i) => /value="(\w+)"/.exec(i)?.[1])).toEqual(["off", "light", "full"]);
    expect(levels.filter((i) => /\bchecked/.test(i)).map((i) => /value="(\w+)"/.exec(i)?.[1])).toEqual(["light"]);
    expect(html).toContain("Now: Light.");
    expect(html).toContain("Saved.");
    expect(html).toContain("the lower level applies");
    expect(html).toContain('href="/settings/privacy"');
    expect(html).not.toContain("Enter your grown-up PIN");
  });

  it("says when the family's AI helpers consent is off, and not when it is on (SS-220)", async () => {
    expect(renderToStaticMarkup(await Page(props()))).toContain("One more switch for Light and Full.");
    getConsentStatus.mockResolvedValue({ ...withVpc, granted: ["vpc", "ai_features"] });
    expect(renderToStaticMarkup(await Page(props()))).not.toContain("One more switch");
  });

  it("works after consent is withdrawn, so the parent can still turn AI off", async () => {
    getConsentStatus.mockResolvedValue({ vpc: null, granted: [] });
    expect(renderToStaticMarkup(await Page(props()))).toContain('name="aiLevel"');
  });

  it("denied: without the grown-up PIN the level is shown but can't be changed", async () => {
    getGrownUpPinStatus.mockResolvedValue({ isSet: true, unlocked: false });
    const html = renderToStaticMarkup(await Page(props({ pinError: "wrong_pin" })));
    expect(html).toContain("Now: Light.");
    expect(html).toContain('name="next" value="/family/children/child-a"');
    expect(html).toContain("isn’t your grown-up PIN");
    expect(html).not.toContain('name="childProfileId"');
    expect(html).not.toContain('name="aiLevel"');
  });

  it("denied: signed out, or in kid mode, goes to sign-in and reads nothing", async () => {
    currentParent.mockResolvedValue(null);
    await expect(Page(props())).rejects.toEqual(new Redirected("/sign-in"));
    expect(getChildProfile).not.toHaveBeenCalled();
  });

  it.each(["outside_family", "not_found"] as const)("cross-family or missing (%s): not found", async (reason) => {
    getChildProfile.mockRejectedValue(new AccessDeniedError(reason));
    await expect(Page(props({}, "child-b"))).rejects.toBeInstanceOf(NotFound);
  });

  it("an ID with unsafe characters is not found and never read", async () => {
    await expect(Page(props({}, "a/../b"))).rejects.toBeInstanceOf(NotFound);
    expect(getChildProfile).not.toHaveBeenCalled();
  });

  it("shows a known error message and nothing from the query string", async () => {
    const html = renderToStaticMarkup(await Page(props({ aiError: "<script>x</script>" })));
    expect(html).not.toContain("<script>x");
    expect(html).toContain("We couldn’t change that.");
  });
});
