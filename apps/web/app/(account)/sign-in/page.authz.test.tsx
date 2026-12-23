import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

// Route authorization test for /sign-in (SS-60). The page shows only the
// public sign-in form; a signed-in parent is sent to their own family, and
// the page never loads family data. Session-to-family resolution is tested in
// packages/db/test/access/auth.authz.test.ts. Synthetic data only.

const currentParent = vi.fn();
const turnstileSiteKey = vi.fn();
const currentKidMode = vi.fn();
const googleSignInEnabled = vi.fn();
vi.mock("@/lib/auth", () => ({
  currentParent: () => currentParent(),
  currentKidMode: () => currentKidMode(),
  googleSignInEnabled: () => googleSignInEnabled(),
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

const render = (params: { error?: string } = {}) => Page({ searchParams: Promise.resolve(params) });

beforeEach(() => {
  currentParent.mockReset();
  turnstileSiteKey.mockReset();
  turnstileSiteKey.mockResolvedValue("synthetic-site-key");
  googleSignInEnabled.mockReset();
  googleSignInEnabled.mockResolvedValue(false);
  currentKidMode.mockReset();
  currentKidMode.mockResolvedValue({ state: "signed_out" });
});

const parentA = { kind: "parent", parentUserId: "parent-a", familyId: "fam-a", grownUpPinVerified: false } as const;

describe("/sign-in", () => {
  it("allowed: shows the form, with the Turnstile check, to someone not signed in", async () => {
    currentParent.mockResolvedValue(null);
    const html = renderToStaticMarkup(await render());
    expect(html).toContain('name="email"');
    expect(html).toContain('name="password"');
    expect(html).not.toContain("fam-");
  });

  it("denied: a signed-in parent is redirected to their family instead", async () => {
    currentParent.mockResolvedValue(parentA);
    await expect(render()).rejects.toEqual(new Redirected("/family"));
  });

  it("cross-family: the redirect target names no family, so nobody can be sent into another family's area", async () => {
    currentParent.mockResolvedValue({ ...parentA, familyId: "fam-b" });
    await expect(render()).rejects.toEqual(new Redirected("/family"));
  });

  it("fails closed when Turnstile has no site key: no form at all", async () => {
    currentParent.mockResolvedValue(null);
    turnstileSiteKey.mockResolvedValue(undefined);
    const html = renderToStaticMarkup(await render());
    expect(html).not.toContain("<form");
    expect(html).toContain("aren’t available");
  });

  it("asks nothing about a child", async () => {
    currentParent.mockResolvedValue(null);
    const html = renderToStaticMarkup(await render()).toLowerCase();
    const names = [...html.matchAll(/name="([^"]+)"/g)].map((m) => m[1]);
    expect(names.every((n) => ["name", "email", "password"].includes(n ?? ""))).toBe(true);
    for (const word of ["nickname", "age band", "avatar", "birthday", "school"]) expect(html).not.toContain(word);
  });

  it("denied: a device in kid mode (SS-64) goes back to kid sign-in, not the parent form", async () => {
    currentParent.mockResolvedValue(null);
    currentKidMode.mockResolvedValue({ state: "kid_mode", child: null });
    await expect(render()).rejects.toEqual(new Redirected("/kids"));
  });

  it("offers Google only where it is configured (SS-213), as a button in our own page with nothing loaded from Google", async () => {
    currentParent.mockResolvedValue(null);
    expect(renderToStaticMarkup(await render())).not.toContain("Google");
    googleSignInEnabled.mockResolvedValue(true);
    const html = renderToStaticMarkup(await render());
    expect(html).toMatch(/<button type="button"[^>]*>.*Continue with Google<\/button>/);
    expect(html).not.toMatch(/(?:src|href)="https?:/);
  });

  it("explains a failed Google sign-in in plain words, and never shows the code it came back with", async () => {
    currentParent.mockResolvedValue(null);
    googleSignInEnabled.mockResolvedValue(true);
    expect(renderToStaticMarkup(await render({ error: "account_not_linked" }))).toContain("Sign in with your password instead.");
    for (const error of ["<b>x</b>", "constructor", "state_mismatch"]) {
      const html = renderToStaticMarkup(await render({ error }));
      expect(html).toContain("sign you in with Google. Please try again.");
      expect(html).not.toContain(error);
      expect(html).not.toContain("&lt;b&gt;");
    }
  });
});
