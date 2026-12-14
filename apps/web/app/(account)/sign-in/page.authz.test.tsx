import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

// Route authorization test for /sign-in (SS-60). The page shows only the
// public sign-in form; a signed-in parent is sent to their own family, and
// the page never loads family data. Session-to-family resolution is tested in
// packages/db/test/access/auth.authz.test.ts. Synthetic data only.

const currentParent = vi.fn();
const turnstileSiteKey = vi.fn();
const currentKidMode = vi.fn();
vi.mock("@/lib/auth", () => ({
  currentParent: () => currentParent(),
  currentKidMode: () => currentKidMode(),
  turnstileSiteKey: () => turnstileSiteKey(),
}));
vi.mock("next/script", () => ({ default: () => null }));

class Redirected extends Error {
  constructor(readonly to: string) {
    super(`redirect ${to}`);
  }
}
vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: () => undefined, refresh: () => undefined }),
  redirect: (to: string) => {
    throw new Redirected(to);
  },
}));

const { default: Page } = await import("./page");

beforeEach(() => {
  currentParent.mockReset();
  turnstileSiteKey.mockReset();
  turnstileSiteKey.mockResolvedValue("synthetic-site-key");
  currentKidMode.mockReset();
  currentKidMode.mockResolvedValue({ state: "signed_out" });
});

const parentA = { kind: "parent", parentUserId: "parent-a", familyId: "fam-a", grownUpPinVerified: false } as const;

describe("/sign-in", () => {
  it("allowed: shows the form, with the Turnstile check, to someone not signed in", async () => {
    currentParent.mockResolvedValue(null);
    const html = renderToStaticMarkup(await Page());
    expect(html).toContain('name="email"');
    expect(html).toContain('name="password"');
    expect(html).not.toContain("fam-");
  });

  it("denied: a signed-in parent is redirected to their family instead", async () => {
    currentParent.mockResolvedValue(parentA);
    await expect(Page()).rejects.toEqual(new Redirected("/family"));
  });

  it("cross-family: the redirect target names no family, so nobody can be sent into another family's area", async () => {
    currentParent.mockResolvedValue({ ...parentA, familyId: "fam-b" });
    await expect(Page()).rejects.toEqual(new Redirected("/family"));
  });

  it("fails closed when Turnstile has no site key: no form at all", async () => {
    currentParent.mockResolvedValue(null);
    turnstileSiteKey.mockResolvedValue(undefined);
    const html = renderToStaticMarkup(await Page());
    expect(html).not.toContain("<form");
    expect(html).toContain("aren’t available");
  });

  it("asks nothing about a child", async () => {
    currentParent.mockResolvedValue(null);
    const html = renderToStaticMarkup(await Page()).toLowerCase();
    const names = [...html.matchAll(/name="([^"]+)"/g)].map((m) => m[1]);
    expect(names.every((n) => ["name", "email", "password"].includes(n ?? ""))).toBe(true);
    for (const word of ["nickname", "age band", "avatar", "birthday", "school"]) expect(html).not.toContain(word);
  });

  it("denied: a device in kid mode (SS-64) goes back to kid sign-in, not the parent form", async () => {
    currentParent.mockResolvedValue(null);
    currentKidMode.mockResolvedValue({ state: "kid_mode", child: null });
    await expect(Page()).rejects.toEqual(new Redirected("/kids"));
  });
});
