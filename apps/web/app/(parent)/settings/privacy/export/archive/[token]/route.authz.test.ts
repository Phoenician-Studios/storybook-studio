import { beforeEach, describe, expect, it, vi } from "vitest";

// Route authorization test for GET /settings/privacy/export/archive/<token>
// (SS-166): one download of a ZIP, for the signed-in parent of the family it
// belongs to, with the grown-up PIN (checked by the data-access layer, tested
// in packages/db/test/access/dataExport.authz.test.ts). Every refusal is the
// same 404. Synthetic data only.

const currentParent = vi.fn();
const readDataExport = vi.fn();
const log = vi.fn();
const db = { synthetic: true };
const media = { bucket: {}, signingSecret: "synthetic" };
vi.mock("@/lib/auth", () => ({ currentParent: () => currentParent() }));
vi.mock("@/lib/bindings", () => ({ getBindings: async () => ({ db, media, appEnv: "local" }) }));
vi.mock("@/lib/log", () => ({ serverLog: { log: (...args: unknown[]) => log(...args) }, errorName: (e: unknown) => (e instanceof Error ? e.name : "unknown") }));
vi.mock("@storybook-studio/db/access", async (original) => ({
  ...(await original<typeof import("@storybook-studio/db/access")>()),
  readDataExport: (...args: unknown[]) => readDataExport(...args),
}));

const { AccessDeniedError } = await import("@storybook-studio/db/access");
const { GET } = await import("./route");

const token = "v1.synthetic.token";
const parentA = { kind: "parent", parentUserId: "parent-a", familyId: "fam-a", grownUpPinVerified: true } as const;
const call = () => GET(new Request(`http://localhost:3000/settings/privacy/export/archive/${token}`), { params: Promise.resolve({ token }) });

beforeEach(() => {
  currentParent.mockReset();
  readDataExport.mockReset();
  log.mockReset();
});

describe("GET /settings/privacy/export/archive/[token]", () => {
  it("allowed: streams the ZIP as an uncached attachment", async () => {
    currentParent.mockResolvedValue(parentA);
    readDataExport.mockResolvedValue({ ok: true, body: new Response("PK-synthetic").body, size: 12, filename: "storybook-studio-children-2026-12-14.zip" });
    const response = await call();
    expect(readDataExport).toHaveBeenCalledWith({ db, actor: parentA }, media, token);
    expect(response.status).toBe(200);
    expect(response.headers.get("Content-Type")).toBe("application/zip");
    expect(response.headers.get("Content-Length")).toBe("12");
    expect(response.headers.get("Content-Disposition")).toBe('attachment; filename="storybook-studio-children-2026-12-14.zip"');
    expect(response.headers.get("Cache-Control")).toBe("private, no-store");
    expect(await response.text()).toBe("PK-synthetic");
  });

  it("denied: without a verified session the token alone gets nothing", async () => {
    currentParent.mockResolvedValue(null);
    const response = await call();
    expect(response.status).toBe(303);
    expect(readDataExport).not.toHaveBeenCalled();
  });

  it("denied: no PIN, or a refused token, is a plain 404", async () => {
    currentParent.mockResolvedValue({ ...parentA, grownUpPinVerified: false });
    readDataExport.mockRejectedValueOnce(new AccessDeniedError("grown_up_pin_required"));
    expect((await call()).status).toBe(404);
    readDataExport.mockResolvedValueOnce({ ok: false, status: 404, reason: "expired" });
    expect((await call()).status).toBe(404);
    expect(JSON.stringify(log.mock.calls)).not.toContain(token);
  });

  it("cross-family: another family's parent with the token gets the same 404", async () => {
    const parentB = { ...parentA, parentUserId: "parent-b", familyId: "fam-b" };
    currentParent.mockResolvedValue(parentB);
    readDataExport.mockRejectedValue(new AccessDeniedError("outside_family"));
    const response = await call();
    expect(readDataExport).toHaveBeenCalledWith({ db, actor: parentB }, media, token);
    expect(response.status).toBe(404);
    expect(log).toHaveBeenCalledWith("warn", "privacy.archive_download_refused", { error: "AccessDeniedError", reason: "outside_family" });
  });
});
