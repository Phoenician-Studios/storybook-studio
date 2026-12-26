import { beforeEach, describe, expect, it, vi } from "vitest";

// The session is verified once per page render (SS-236, docs/page-speed.md):
// the layout and the page both ask who is acting, and each check is several
// D1 round trips. React's `cache` only works inside a server render, so this
// stands in for one render: `newRender()` starts the next.

let renderId = 0;
const newRender = () => (renderId += 1);

vi.mock("react", () => ({
  cache: (fn: () => unknown) => {
    let of = -1;
    let value: unknown;
    return () => {
      if (of !== renderId) {
        of = renderId;
        value = fn();
      }
      return value;
    };
  },
}));
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("./bindings", () => ({ getBindings: async () => ({ db: {}, authSettings: {}, emailSettings: {} }) }));
vi.mock("./email", () => ({ emailSenderFor: () => undefined }));
vi.mock("./log", () => ({ serverLog: { log: vi.fn() } }));
const currentStaffView = vi.fn();
vi.mock("./staffView/session", () => ({ currentStaffView: () => currentStaffView() }));
const getSessionActors = vi.fn();
vi.mock("@storybook-studio/db/access", () => ({
  createParentAuth: () => ({}),
  parseParentAuthConfig: () => ({}),
  parseGoogleSignIn: () => undefined,
  listKidModeProfiles: vi.fn(),
  getSessionActors: () => getSessionActors(),
}));

const { currentChild, currentKidMode, currentParent } = await import("./auth");

const parent = { kind: "parent", parentUserId: "parent-a", familyId: "fam-a", grownUpPinVerified: false };
const child = { kind: "child", childProfileId: "child-a", familyId: "fam-a", parentUserId: "parent-a" };

beforeEach(() => {
  newRender();
  currentStaffView.mockReset().mockResolvedValue(null);
  getSessionActors.mockReset().mockResolvedValue({ parent, child: null, kidMode: { state: "parent" } });
});

describe("who is acting", () => {
  it("is asked of the database once per render, however many times a screen asks", async () => {
    expect(await currentChild()).toBeNull();
    expect(await currentParent()).toEqual(parent);
    expect(await currentKidMode()).toEqual({ state: "parent" });
    expect(await currentParent()).toEqual(parent);
    expect(getSessionActors).toHaveBeenCalledTimes(1);
  });

  it("is asked again on the next render, so kid mode closes the parent area at once", async () => {
    expect(await currentParent()).toEqual(parent);
    newRender();
    getSessionActors.mockResolvedValue({ parent: null, child, kidMode: { state: "kid_mode", child } });
    expect(await currentParent()).toBeNull();
    expect(await currentChild()).toEqual(child);
  });

  it("fails closed to signed out", async () => {
    getSessionActors.mockRejectedValue(new Error("synthetic"));
    expect(await currentParent()).toBeNull();
    expect(await currentChild()).toBeNull();
    expect(await currentKidMode()).toEqual({ state: "signed_out" });
  });

  it("in a staff view, is the viewed parent or child and never the browser's own session", async () => {
    currentStaffView.mockResolvedValue({ viewing: "parent", parent, child: null });
    expect(await currentParent()).toEqual(parent);
    expect(await currentKidMode()).toEqual({ state: "parent" });
    newRender();
    currentStaffView.mockResolvedValue({ viewing: "child", parent: null, child });
    expect(await currentParent()).toBeNull();
    expect(await currentChild()).toEqual(child);
    expect(await currentKidMode()).toEqual({ state: "kid_mode", child });
    expect(getSessionActors).not.toHaveBeenCalled();
  });
});
