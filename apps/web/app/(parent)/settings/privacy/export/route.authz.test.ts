import { beforeEach, describe, expect, it, vi } from "vitest";

// Route authorization test for /settings/privacy/export (SS-66): the
// download of every child's data, for the signed-in parent's own family,
// behind the grown-up PIN (checked by the data-access layer, tested in
// packages/db/test/access/withdrawal.authz.test.ts). Synthetic data only.

const currentParent = vi.fn();
const exportChildData = vi.fn();
const log = vi.fn();
const db = { synthetic: true };
vi.mock("@/lib/auth", () => ({ currentParent: () => currentParent() }));
vi.mock("@/lib/bindings", () => ({ getBindings: async () => ({ db, appEnv: "local" }) }));
vi.mock("@/lib/log", () => ({ serverLog: { log: (...args: unknown[]) => log(...args) }, errorName: (e: unknown) => (e instanceof Error ? e.name : "unknown") }));
vi.mock("@storybook-studio/db/access", async (original) => ({
  ...(await original<typeof import("@storybook-studio/db/access")>()),
  exportChildData: (...args: unknown[]) => exportChildData(...args),
}));

const { AccessDeniedError } = await import("@storybook-studio/db/access");
const { GET } = await import("./route");

const parentA = { kind: "parent", parentUserId: "parent-a", familyId: "fam-a", grownUpPinVerified: true } as const;
const request = () => new Request("http://localhost:3000/settings/privacy/export");
const data = { format: "storybook-studio-child-data", version: 1, exportedAt: "2026-12-14T00:00:00.000Z", scheduledDeletion: null, children: [], notes: [] };

beforeEach(() => {
  currentParent.mockReset();
  exportChildData.mockReset();
  log.mockReset();
  exportChildData.mockResolvedValue(data);
});

describe("GET /settings/privacy/export", () => {
  it("allowed: downloads the session family's data as an uncached JSON attachment", async () => {
    currentParent.mockResolvedValue(parentA);
    const response = await GET(request());
    expect(response.status).toBe(200);
    expect(exportChildData).toHaveBeenCalledWith({ db, actor: parentA }, "fam-a");
    expect(response.headers.get("Content-Disposition")).toBe('attachment; filename="storybook-studio-children-2026-12-14.json"');
    expect(response.headers.get("Cache-Control")).toBe("private, no-store");
    expect(await response.json()).toEqual(data);
  });

  it("denied: without a verified session (or in kid mode), it goes to sign-in without exporting", async () => {
    currentParent.mockResolvedValue(null);
    const response = await GET(request());
    expect(response.status).toBe(303);
    expect(response.headers.get("Location")).toBe("http://localhost:3000/sign-in");
    expect(exportChildData).not.toHaveBeenCalled();
  });

  it("denied: a closed grown-up PIN gate sends the parent back to unlock it", async () => {
    currentParent.mockResolvedValue({ ...parentA, grownUpPinVerified: false });
    exportChildData.mockRejectedValue(new AccessDeniedError("grown_up_pin_required"));
    const response = await GET(request());
    expect(response.headers.get("Location")).toBe("http://localhost:3000/settings/privacy?error=pin");
  });

  it("cross-family: exports only the session's family, and a policy denial returns no data", async () => {
    const parentB = { ...parentA, parentUserId: "parent-b", familyId: "fam-b" };
    currentParent.mockResolvedValue(parentB);
    exportChildData.mockRejectedValue(new AccessDeniedError("outside_family"));
    const response = await GET(request());
    expect(exportChildData).toHaveBeenCalledWith({ db, actor: parentB }, "fam-b");
    expect(response.status).toBe(303);
    expect(response.headers.get("Location")).toBe("http://localhost:3000/settings/privacy?error=failed");
    expect(log).toHaveBeenCalledWith("warn", "privacy.export_refused", { error: "AccessDeniedError", reason: "outside_family" });
  });
});
