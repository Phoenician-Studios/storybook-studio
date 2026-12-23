import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

// Route authorization test for /sign-up (SS-60). The page shows only the
// public sign-up form; a signed-in parent is sent to their own family, and
// the page never loads family data. Session-to-family resolution is tested in
// packages/db/test/access/auth.authz.test.ts. Synthetic data only.

const currentParent = vi.fn();
const turnstileSiteKey = vi.fn();
const googleSignInEnabled = vi.fn();
vi.mock("@/lib/auth", () => ({ currentParent: () => currentParent(), googleSignInEnabled: () => googleSignInEnabled(), turnstileSiteKey: () => turnstileSiteKey() }));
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
  googleSignInEnabled.mockReset();
  googleSignInEnabled.mockResolvedValue(false);
  turnstileSiteKey.mockReset();
  turnstileSiteKey.mockResolvedValue("synthetic-site-key");
});

const parentA = { kind: "parent", parentUserId: "parent-a", familyId: "fam-a", grownUpPinVerified: false } as const;

describe("/sign-up", () => {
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

  it("offers Google only where it is configured (SS-213)", async () => {
    currentParent.mockResolvedValue(null);
    expect(renderToStaticMarkup(await Page())).not.toContain("Google");
    googleSignInEnabled.mockResolvedValue(true);
    expect(renderToStaticMarkup(await Page())).toContain("Continue with Google");
  });

  it("asks nothing about a child", async () => {
    currentParent.mockResolvedValue(null);
    const html = renderToStaticMarkup(await Page()).toLowerCase();
    const names = [...html.matchAll(/name="([^"]+)"/g)].map((m) => m[1]);
    expect(names.every((n) => ["name", "email", "password"].includes(n ?? ""))).toBe(true);
    for (const word of ["nickname", "age band", "avatar", "birthday", "school"]) expect(html).not.toContain(word);
  });
});
