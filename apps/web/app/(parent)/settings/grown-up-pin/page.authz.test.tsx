import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

// Route authorization test for /settings/grown-up-pin (SS-65): set or change
// the signed-in parent's own grown-up PIN, with the account password. The
// status is read through the policy layer for the session's own family; the
// write is tested in packages/db/test/access/grownUpPin.authz.test.ts.
// Synthetic data only.

const currentParent = vi.fn();
const getGrownUpPinStatus = vi.fn();
const db = { synthetic: true };
vi.mock("@/lib/auth", () => ({ currentParent: () => currentParent() }));
vi.mock("@/lib/bindings", () => ({ getBindings: async () => ({ db, appEnv: "local" }) }));
vi.mock("@/lib/grownUp/actions", () => ({ setGrownUpPinAction: async () => undefined, lockGrownUpAction: async () => undefined }));
vi.mock("@storybook-studio/db/access", async (original) => ({
  ...(await original<typeof import("@storybook-studio/db/access")>()),
  getGrownUpPinStatus: (...args: unknown[]) => getGrownUpPinStatus(...args),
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
const params = (q: { error?: string; saved?: string; next?: string } = {}) => ({ searchParams: Promise.resolve(q) });

beforeEach(() => {
  currentParent.mockReset();
  getGrownUpPinStatus.mockReset();
});

describe("/settings/grown-up-pin", () => {
  it("allowed: a parent without a PIN (new, or made before SS-65) sets one with their password", async () => {
    currentParent.mockResolvedValue(parentA);
    getGrownUpPinStatus.mockResolvedValue({ isSet: false, unlocked: false });
    const html = renderToStaticMarkup(await Page(params({ next: "/consent" })));
    expect(getGrownUpPinStatus).toHaveBeenCalledWith({ db, actor: parentA }, "fam-a");
    expect(html).toContain("Set your grown-up PIN");
    expect(html).toContain('name="password"');
    expect(html).toContain('autoComplete="current-password"');
    expect(html).toContain('name="pin"');
    expect(html).toContain('name="pinConfirm"');
    expect(html).toContain('name="next" value="/consent"');
    expect(html).not.toContain("Lock now");
  });

  it("allowed: a parent who signed up with Google (SS-213) chooses an account password with their first PIN", async () => {
    currentParent.mockResolvedValue(parentA);
    getGrownUpPinStatus.mockResolvedValue({ isSet: false, unlocked: false, needsPassword: true });
    const html = renderToStaticMarkup(await Page(params({ error: "weak_password" })));
    expect(html).toContain("Choose an account password");
    expect(html).toContain('autoComplete="new-password"');
    expect(html).toContain('minLength="12"');
    expect(html).toContain("Please choose a password of at least 12 characters.");
  });

  it("allowed: changing it asks for the password, not the old PIN, and offers to lock this device", async () => {
    currentParent.mockResolvedValue({ ...parentA, grownUpPinVerified: true });
    getGrownUpPinStatus.mockResolvedValue({ isSet: true, unlocked: true });
    const html = renderToStaticMarkup(await Page(params({ saved: "1", next: "https://evil.example.test" })));
    expect(html).toContain("Change your grown-up PIN");
    expect(html).toContain("You don’t need the old PIN");
    expect(html).not.toContain('name="oldPin"');
    expect(html).toContain("Lock now");
    expect(html).toContain("Your grown-up PIN is saved.");
    // `next` only ever points inside the app.
    expect(html).toContain('name="next" value="/settings/grown-up-pin"');
    expect(html).not.toContain("evil.example.test");
  });

  it("shows only known error messages", async () => {
    currentParent.mockResolvedValue(parentA);
    getGrownUpPinStatus.mockResolvedValue({ isSet: true, unlocked: false });
    expect(renderToStaticMarkup(await Page(params({ error: "matches_child_pin" })))).toContain("one of your children’s PINs");
    const html = renderToStaticMarkup(await Page(params({ error: "<script>x</script>" })));
    expect(html).not.toContain("<script>x");
    expect(html).toContain("couldn’t save your PIN");
  });

  it("denied: anyone without a verified session (or in kid mode) goes to sign-in", async () => {
    currentParent.mockResolvedValue(null);
    await expect(Page(params())).rejects.toEqual(new Redirected("/sign-in"));
    expect(getGrownUpPinStatus).not.toHaveBeenCalled();
  });

  it("cross-family: reads only the session's family, and a policy denial renders nothing", async () => {
    const parentB = { ...parentA, parentUserId: "parent-b", familyId: "fam-b" };
    currentParent.mockResolvedValue(parentB);
    getGrownUpPinStatus.mockRejectedValue(new AccessDeniedError("outside_family"));
    await expect(Page(params())).rejects.toBeInstanceOf(AccessDeniedError);
    expect(getGrownUpPinStatus).toHaveBeenCalledWith({ db, actor: parentB }, "fam-b");
  });
});
