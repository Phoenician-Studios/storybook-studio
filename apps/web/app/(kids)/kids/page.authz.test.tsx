import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

// Route authorization test for /kids (SS-64): kid sign-in is offered only on
// a device with an active parent session in kid mode, and lists only that
// session's family's children (resolved in @storybook-studio/db/access and
// tested there against a local D1, cross-family cases included:
// packages/db/test/access/kidMode.authz.test.ts). Synthetic data only.

const currentKidMode = vi.fn();
const kidModeProfiles = vi.fn();
vi.mock("@/lib/auth", () => ({ currentKidMode: () => currentKidMode(), kidModeProfiles: () => kidModeProfiles() }));
vi.mock("@/components/account/SignOutButton", () => ({ SignOutButton: ({ label }: { label?: string }) => label ?? "Sign out" }));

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

const { default: Page } = await import("./page");

const params = (q: { child?: string; error?: string } = {}) => ({ searchParams: Promise.resolve(q) });
const kidA = { id: "child-a", nickname: "Kid Aye", avatar: "avatar-fox", ageBand: "5-8" } as const;
const kidS = { id: "sibling-a", nickname: "Kid Ess", avatar: "avatar-owl", ageBand: "9-12" } as const;

beforeEach(() => {
  currentKidMode.mockReset();
  kidModeProfiles.mockReset();
  kidModeProfiles.mockResolvedValue([kidA, kidS]);
});

describe("/kids", () => {
  it("allowed: in kid mode, shows the family's children and the picture pad for the chosen one", async () => {
    currentKidMode.mockResolvedValue({ state: "kid_mode", child: null });
    const html = renderToStaticMarkup(await Page(params({ child: "sibling-a" })));
    expect(html).toContain("Kid Aye");
    expect(html).toContain("Hi Kid Ess!");
    expect(html).toContain('name="childProfileId" value="sibling-a"');
    expect(html).toContain("I’m a grown-up");
    // SS-65: "I'm a grown-up" asks for the grown-up PIN instead of signing out.
    expect(html).toContain('href="/kids/grown-up"');
    // Every picture button is a big target with a name, not reading alone.
    expect(html.match(/aria-label="(Sun|Tree|Heart|Fish|Moon|Star|Boat|Apple|Flower|Cloud), \d"/g)).toHaveLength(10);
    expect(html.match(/min-h-24 min-w-24/g)).toHaveLength(10);
  });

  it("allowed: says why a sign-in didn't work, in kid words", async () => {
    currentKidMode.mockResolvedValue({ state: "kid_mode", child: null });
    expect(renderToStaticMarkup(await Page(params({ child: "child-a", error: "wrong_pin" })))).toContain("Try again!");
    expect(renderToStaticMarkup(await Page(params({ child: "child-a", error: "rate_limited" })))).toContain("take a little break");
  });

  it("allowed: a signed-in child goes to their home", async () => {
    currentKidMode.mockResolvedValue({ state: "kid_mode", child: { kind: "child", childProfileId: "child-a", familyId: "fam-a", parentUserId: "parent-a" } });
    await expect(Page(params())).rejects.toEqual(new Redirected("/kids/home"));
  });

  it("denied: no child login without an active parent session", async () => {
    currentKidMode.mockResolvedValue({ state: "signed_out" });
    const html = renderToStaticMarkup(await Page(params({ child: "child-a" })));
    expect(html).toContain("Ask a grown-up to sign in");
    expect(html).not.toContain("childProfileId");
    expect(kidModeProfiles).not.toHaveBeenCalled();
  });

  it("denied: a parent session not in kid mode gets the hand-over step, not the picker", async () => {
    currentKidMode.mockResolvedValue({ state: "parent" });
    const html = renderToStaticMarkup(await Page(params({ child: "child-a" })));
    expect(html).toContain("Start kid mode");
    expect(html).not.toContain("childProfileId");
    expect(kidModeProfiles).not.toHaveBeenCalled();
  });

  // SS-187: the hand-over step is the parent's, so it wears the grown-up skin
  // inside the kid layout; every screen a child reads keeps the kid look.
  it("skin: the hand-over step is in the grown-up look, with nothing of the kid look", async () => {
    currentKidMode.mockResolvedValue({ state: "parent" });
    const html = renderToStaticMarkup(await Page(params()));
    expect(html.match(/data-skin="grown-up"/g)).toHaveLength(1);
    expect(html).toContain("Hand this device to your child");
    expect(html).toMatch(/<button type="submit" class="[^"]*min-h-control[^"]*rounded-control[^"]*">Start kid mode<\/button>/);
    expect(html).toContain('href="/family"');
    expect(html).not.toMatch(/font-story|rounded-2xl|font-bold|min-h-14|outline-marigold|border-2/);
  });

  it("skin: the screens a child reads never get the grown-up skin", async () => {
    currentKidMode.mockResolvedValue({ state: "signed_out" });
    const signedOut = renderToStaticMarkup(await Page(params()));
    expect(signedOut).not.toContain("data-skin");
    expect(signedOut).toContain("font-story");
    expect(signedOut).toContain("min-h-14");
    currentKidMode.mockResolvedValue({ state: "kid_mode", child: null });
    for (const q of [{}, { child: "child-a" }, { child: "child-a", error: "wrong_pin" }]) {
      const picker = renderToStaticMarkup(await Page(params(q)));
      expect(picker).not.toContain("data-skin");
      expect(picker).toContain("font-story");
    }
  });

  it("cross-family: a child ID from another family in the URL shows no picture pad", async () => {
    currentKidMode.mockResolvedValue({ state: "kid_mode", child: null });
    const html = renderToStaticMarkup(await Page(params({ child: "child-b" })));
    expect(html).not.toContain("child-b");
    expect(html).not.toContain('name="childProfileId"');
  });
});
