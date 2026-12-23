import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

// Route authorization test for /consent (SS-61). The page reads the consent
// status through the policy layer for the signed-in parent's own family; the
// family ID comes from the session actor, never from the request. The policy
// and data-access rules themselves are tested in packages/policy and
// packages/db/test/access/consent.authz.test.ts. Synthetic data only.

const currentParent = vi.fn();
const getGrownUpPinStatus = vi.fn();
const getConsentStatus = vi.fn();
const getBindings = vi.fn();
vi.mock("@/lib/auth", () => ({ currentParent: () => currentParent() }));
vi.mock("@/lib/bindings", () => ({ getBindings: () => getBindings() }));
vi.mock("@/lib/consent/actions", () => ({ grantParentalConsent: async () => undefined }));
vi.mock("@/lib/grownUp/actions", () => ({ unlockGrownUpAction: async () => undefined }));
vi.mock("@storybook-studio/db/access", async (original) => ({
  ...(await original<typeof import("@storybook-studio/db/access")>()),
  getGrownUpPinStatus: (...args: unknown[]) => getGrownUpPinStatus(...args),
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
const { directNotice } = await import("@/lib/consent/notice");
const { default: Page } = await import("./page");

const parentA = { kind: "parent", parentUserId: "parent-a", familyId: "fam-a", grownUpPinVerified: false } as const;
const params = (error?: string) => ({ searchParams: Promise.resolve(error ? { error } : {}) });
const db = { synthetic: true };

beforeEach(() => {
  currentParent.mockReset();
  getGrownUpPinStatus.mockReset();
  // The grown-up PIN is set and the gate is open, unless a test says otherwise (SS-65).
  getGrownUpPinStatus.mockResolvedValue({ isSet: true, unlocked: true });
  getConsentStatus.mockReset();
  getBindings.mockReset();
  getBindings.mockResolvedValue({ db, appEnv: "local" });
  getConsentStatus.mockResolvedValue({ vpc: null, granted: [] });
});

describe("/consent", () => {
  it("denied: without the grown-up PIN the consent form is replaced by the PIN gate (SS-65)", async () => {
    currentParent.mockResolvedValue(parentA);
    getGrownUpPinStatus.mockResolvedValue({ isSet: true, unlocked: false });
    const html = renderToStaticMarkup(await Page(params()));
    expect(html).toContain(directNotice.title);
    expect(html).not.toContain('name="confirmParent"');
    expect(html).toContain('name="next" value="/consent"');
    expect(getGrownUpPinStatus).toHaveBeenCalledWith({ db, actor: parentA }, "fam-a");
  });

  it("a parent without a grown-up PIN (made before SS-65) is sent to set one first", async () => {
    currentParent.mockResolvedValue(parentA);
    getGrownUpPinStatus.mockResolvedValue({ isSet: false, unlocked: false });
    const html = renderToStaticMarkup(await Page(params()));
    expect(html).toContain('href="/settings/grown-up-pin?next=%2Fconsent"');
    expect(html).not.toContain('name="confirmParent"');
  });

  it("allowed: shows the direct notice before the consent form, for the parent's own family", async () => {
    currentParent.mockResolvedValue(parentA);
    const html = renderToStaticMarkup(await Page(params()));
    expect(getConsentStatus).toHaveBeenCalledWith({ db, actor: parentA }, "fam-a");
    const notice = html.indexOf(directNotice.title);
    const form = html.indexOf("<form");
    expect(notice).toBeGreaterThan(-1);
    expect(form).toBeGreaterThan(notice);
    expect(html).toContain(`value="${directNotice.version}"`);
    expect(html).toContain('name="confirmParent"');
    expect(html).toContain('name="vpc_local_test"');
  });

  it("renders the retention schedule inline in the notice", async () => {
    currentParent.mockResolvedValue(parentA);
    const html = renderToStaticMarkup(await Page(params()));
    expect(html).toContain("<table");
    expect(html).toContain("How it’s deleted");
    expect(html).toContain("Deleted within 24 hours of processing");
  });

  it("asks nothing about a child", async () => {
    currentParent.mockResolvedValue(parentA);
    const html = renderToStaticMarkup(await Page(params()));
    const names = [...html.matchAll(/name="([^"]+)"/g)].map((m) => m[1]);
    expect(names.sort()).toEqual(["confirmParent", "noticeVersion", "vpc_local_test"]);
  });

  it.each(["dev", "production"])("fails closed on %s, where no verification method is configured: notice, but no form", async (appEnv) => {
    currentParent.mockResolvedValue(parentA);
    getBindings.mockResolvedValue({ db, appEnv });
    const html = renderToStaticMarkup(await Page(params()));
    expect(html).toContain(directNotice.title);
    expect(html).not.toContain("<form");
    expect(html).toContain("isn’t available yet");
  });

  it("staging offers the test check, labelled as one, for made-up children only (SS-215)", async () => {
    currentParent.mockResolvedValue(parentA);
    getBindings.mockResolvedValue({ db, appEnv: "staging" });
    const html = renderToStaticMarkup(await Page(params()));
    expect(html).toContain('name="vpc_local_test"');
    expect(html).toContain("it proves nothing and is recorded as a test");
    expect(html).toContain("made-up");
  });

  it("shows the recorded consent instead of the form once the family has consented to this notice", async () => {
    currentParent.mockResolvedValue(parentA);
    getConsentStatus.mockResolvedValue({
      vpc: { method: "local_test", noticeVersion: directNotice.version, recordedAt: new Date(0) },
      granted: ["vpc"],
    });
    const html = renderToStaticMarkup(await Page(params()));
    expect(html).toContain("Consent recorded");
    expect(html).not.toContain("<form");
  });

  it("asks again when the family consented to an older notice", async () => {
    currentParent.mockResolvedValue(parentA);
    getConsentStatus.mockResolvedValue({ vpc: { method: "local_test", noticeVersion: "direct-notice-2026-12-draft", recordedAt: new Date(0) }, granted: ["vpc"] });
    const html = renderToStaticMarkup(await Page(params()));
    expect(html).toContain("notice has changed");
    expect(html).toContain("<form");
  });

  it("shows only known error messages", async () => {
    currentParent.mockResolvedValue(parentA);
    expect(renderToStaticMarkup(await Page(params("verify")))).toContain("couldn’t verify you");
    expect(renderToStaticMarkup(await Page(params("synthetic-unknown-error")))).not.toContain("synthetic-unknown-error");
  });

  it("denied: sends anyone without a verified session to sign-in, without reading consent", async () => {
    currentParent.mockResolvedValue(null);
    await expect(Page(params())).rejects.toEqual(new Redirected("/sign-in"));
    expect(getConsentStatus).not.toHaveBeenCalled();
  });

  it("cross-family: reads only the session's family, and a policy denial renders nothing", async () => {
    const parentB = { ...parentA, parentUserId: "parent-b", familyId: "fam-b" };
    currentParent.mockResolvedValue(parentB);
    await Page(params());
    expect(getConsentStatus).toHaveBeenCalledWith({ db, actor: parentB }, "fam-b");
    getConsentStatus.mockRejectedValue(new AccessDeniedError("outside_family"));
    await expect(Page(params())).rejects.toBeInstanceOf(AccessDeniedError);
  });
});
