import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

// Route authorization test for /kids/grown-up (SS-65): the grown-up PIN
// screen that leaves kid mode. Only on a device in kid mode; the PIN is
// checked on the server against the parent of the session the device holds
// (packages/db/test/access/grownUpPin.authz.test.ts, cross-family cases
// included). Synthetic data only.

const currentKidMode = vi.fn();
vi.mock("@/lib/auth", () => ({ currentKidMode: () => currentKidMode() }));
vi.mock("@/lib/grownUp/actions", () => ({ exitKidModeAction: async () => undefined }));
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

const params = (error?: string) => ({ searchParams: Promise.resolve(error ? { error } : {}) });
const childA = { kind: "child", childProfileId: "child-a", familyId: "fam-a", parentUserId: "parent-a" } as const;

beforeEach(() => {
  currentKidMode.mockReset();
});

describe("/kids/grown-up", () => {
  it("allowed: in kid mode, asks for the grown-up PIN (hidden, number pad) and offers to sign out", async () => {
    currentKidMode.mockResolvedValue({ state: "kid_mode", child: null });
    const html = renderToStaticMarkup(await Page(params()));
    expect(html).toContain("Grown-ups only");
    expect(html).toContain('type="password"');
    expect(html).toContain('inputMode="numeric"');
    expect(html).toContain('autoComplete="off"');
    expect(html).toContain("Sign out");
    expect(html).toContain('href="/kids"');
    // Nothing from the parent area or the family is shown here.
    expect(html).not.toContain("fam-a");
  });

  it("a signed-in child goes back to their home, and only known messages are shown", async () => {
    currentKidMode.mockResolvedValue({ state: "kid_mode", child: childA });
    const html = renderToStaticMarkup(await Page(params("<b>x</b>")));
    expect(html).toContain('href="/kids/home"');
    expect(html).not.toContain("<b>x");
    expect(html).toContain("Something went wrong");
    const locked = renderToStaticMarkup(await Page(params("locked")));
    expect(locked).toContain("Too many tries");
  });

  it("denied: without kid mode there is nothing to unlock", async () => {
    currentKidMode.mockResolvedValue({ state: "signed_out" });
    await expect(Page(params())).rejects.toEqual(new Redirected("/kids"));
    currentKidMode.mockResolvedValue({ state: "parent" });
    await expect(Page(params())).rejects.toEqual(new Redirected("/family"));
  });

  it("cross-family: the page reads only this device's session", async () => {
    currentKidMode.mockResolvedValue({ state: "kid_mode", child: null });
    await Page(params());
    expect(currentKidMode).toHaveBeenCalledTimes(1);
  });
});
