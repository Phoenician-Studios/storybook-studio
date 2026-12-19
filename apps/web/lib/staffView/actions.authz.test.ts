import { beforeEach, describe, expect, it, vi } from "vitest";

// Authorization test for the god view's server actions (SS-190). Looking a
// parent up and starting a view need a staff session (currentStaff); the
// staff actor and the staff session come from the request, never the form.
// Exit and the page trail act only on the view behind this browser's view
// cookie. The data-access rules (staff only, a reason, a verified parent, a
// child of the same family, view-only actors) are tested against a local D1
// in packages/db/test/access/staffView.authz.test.ts. Synthetic data only.

const currentStaff = vi.fn();
const findStaffViewTarget = vi.fn();
const startStaffView = vi.fn();
const endStaffView = vi.fn();
const recordStaffViewPage = vi.fn();
const cookieSet = vi.fn();
const cookieDelete = vi.fn();
let token: string | null = null;
const db = { synthetic: true };
vi.mock("@/lib/staff/session", () => ({ currentStaff: () => currentStaff(), getStaffAuth: async () => ({ auth: { staff: true }, db }) }));
vi.mock("@/lib/bindings", () => ({ getBindings: async () => ({ db, appEnv: "staging" }) }));
vi.mock("@/lib/log", () => ({ serverLog: { log: () => undefined }, errorName: (e: unknown) => (e instanceof Error ? e.name : "unknown") }));
vi.mock("./session", async (original) => ({
  ...(await original<typeof import("./session")>()),
  staffViewToken: async () => token,
}));
vi.mock("next/headers", () => ({
  headers: async () => new Headers({ cookie: "staff=synthetic" }),
  cookies: async () => ({ set: (...a: unknown[]) => cookieSet(...a), delete: (...a: unknown[]) => cookieDelete(...a) }),
}));
vi.mock("@storybook-studio/db/access", async (original) => ({
  ...(await original<typeof import("@storybook-studio/db/access")>()),
  findStaffViewTarget: (...a: unknown[]) => findStaffViewTarget(...a),
  startStaffView: (...a: unknown[]) => startStaffView(...a),
  endStaffView: (...a: unknown[]) => endStaffView(...a),
  recordStaffViewPage: (...a: unknown[]) => recordStaffViewPage(...a),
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
    throw new NotFound("not found");
  },
}));

const { AccessDeniedError, InvalidInputError } = await import("@storybook-studio/db/access");
const { endStaffViewAction, findStaffViewTargetAction, recordStaffViewPageAction, startStaffViewAction } = await import("./actions");

const staff = { kind: "admin", staffId: "staff-1" } as const;
const form = (fields: Record<string, string>) => {
  const f = new FormData();
  for (const [k, v] of Object.entries(fields)) f.set(k, v);
  return f;
};

beforeEach(() => {
  for (const m of [currentStaff, findStaffViewTarget, startStaffView, endStaffView, recordStaffViewPage, cookieSet, cookieDelete]) m.mockReset();
  token = null;
});

describe("findStaffViewTargetAction", () => {
  it("allowed: staff look a parent up and land on the page by ID, never by email", async () => {
    currentStaff.mockResolvedValue(staff);
    findStaffViewTarget.mockResolvedValue({ parentUserId: "parent-a" });
    await expect(findStaffViewTargetAction(form({ email: "parent-a@example.test" }))).rejects.toEqual(new Redirected("/admin/view-as?parent=parent-a"));
    expect(findStaffViewTarget).toHaveBeenCalledWith({ db, actor: staff }, { email: "parent-a@example.test" });
  });

  it("denied: no staff session (a parent, a child, a view) is a 404 before any lookup", async () => {
    currentStaff.mockResolvedValue(null);
    await expect(findStaffViewTargetAction(form({ email: "parent-a@example.test" }))).rejects.toBeInstanceOf(NotFound);
    expect(findStaffViewTarget).not.toHaveBeenCalled();
  });

  it("cross-family: an unknown or refused parent looks the same, and the email isn't echoed", async () => {
    currentStaff.mockResolvedValue(staff);
    findStaffViewTarget.mockRejectedValue(new AccessDeniedError("not_found"));
    await expect(findStaffViewTargetAction(form({ email: "parent-b@example.test" }))).rejects.toEqual(new Redirected("/admin/view-as?error=not_found"));
  });
});

describe("startStaffViewAction", () => {
  it("allowed: starts the view from the staff session, sets the view cookie on every path, and opens the family page", async () => {
    currentStaff.mockResolvedValue(staff);
    startStaffView.mockResolvedValue({ token: "synthetic-view-token" });
    await expect(startStaffViewAction(form({ parentUserId: "parent-a", viewAs: "parent", reason: "Synthetic ticket 0001" }))).rejects.toEqual(new Redirected("/family"));
    expect(startStaffView.mock.calls[0]?.[3]).toEqual({ parentUserId: "parent-a", childProfileId: null, reason: "Synthetic ticket 0001" });
    expect(cookieSet).toHaveBeenCalledWith("__Secure-storybook-staging-staff-view", "synthetic-view-token", { httpOnly: true, sameSite: "strict", secure: true, path: "/" });
  });

  it("allowed: viewing a child opens the kid home", async () => {
    currentStaff.mockResolvedValue(staff);
    startStaffView.mockResolvedValue({ token: "synthetic-view-token" });
    await expect(startStaffViewAction(form({ parentUserId: "parent-a", viewAs: "child-a", reason: "Synthetic ticket 0001" }))).rejects.toEqual(new Redirected("/kids/home"));
    expect(startStaffView.mock.calls[0]?.[3]).toMatchObject({ childProfileId: "child-a" });
  });

  it("denied: no staff session is a 404, and a short reason or a refusal sets no cookie", async () => {
    currentStaff.mockResolvedValue(null);
    await expect(startStaffViewAction(form({ parentUserId: "parent-a", viewAs: "parent", reason: "Synthetic ticket" }))).rejects.toBeInstanceOf(NotFound);
    currentStaff.mockResolvedValue(staff);
    startStaffView.mockRejectedValue(new InvalidInputError("reason"));
    await expect(startStaffViewAction(form({ parentUserId: "parent-a", viewAs: "parent", reason: "short" }))).rejects.toEqual(
      new Redirected("/admin/view-as?parent=parent-a&error=reason"),
    );
    expect(cookieSet).not.toHaveBeenCalled();
  });

  it("cross-family: another family's child is refused by the data-access layer and sets no cookie", async () => {
    currentStaff.mockResolvedValue(staff);
    startStaffView.mockRejectedValue(new InvalidInputError("child"));
    await expect(startStaffViewAction(form({ parentUserId: "parent-a", viewAs: "child-b", reason: "Synthetic ticket 0001" }))).rejects.toEqual(
      new Redirected("/admin/view-as?parent=parent-a&error=invalid"),
    );
    expect(cookieSet).not.toHaveBeenCalled();
  });
});

describe("endStaffViewAction and recordStaffViewPageAction", () => {
  it("allowed: Exit ends the view behind this browser's cookie and deletes the cookie", async () => {
    token = "synthetic-view-token";
    await expect(endStaffViewAction()).rejects.toEqual(new Redirected("/admin/view-as?ended=1"));
    expect(endStaffView).toHaveBeenCalledWith(db, "synthetic-view-token");
    expect(cookieDelete).toHaveBeenCalled();
  });

  it("allowed: the trail records the path for this browser's view only", async () => {
    token = "synthetic-view-token";
    await recordStaffViewPageAction("/books/book-a");
    expect(recordStaffViewPage).toHaveBeenCalledWith(db, "synthetic-view-token", "/books/book-a");
  });

  it("denied: without a view cookie nothing is ended or recorded", async () => {
    await expect(endStaffViewAction()).rejects.toEqual(new Redirected("/admin/view-as?ended=1"));
    await recordStaffViewPageAction("/family");
    expect(endStaffView).not.toHaveBeenCalled();
    expect(recordStaffViewPage).not.toHaveBeenCalled();
  });

  it("cross-family: a refused or ended view records nothing and never throws to the page", async () => {
    token = "synthetic-other-token";
    recordStaffViewPage.mockRejectedValue(new Error("synthetic"));
    await expect(recordStaffViewPageAction("/family")).resolves.toBeUndefined();
  });
});
