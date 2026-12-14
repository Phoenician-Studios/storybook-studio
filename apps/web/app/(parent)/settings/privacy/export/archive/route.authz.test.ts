import { beforeEach, describe, expect, it, vi } from "vitest";

// Route authorization test for POST /settings/privacy/export/archive (SS-166):
// making the download ZIP for the signed-in parent's own family, behind the
// grown-up PIN (checked by the data-access layer, tested in
// packages/db/test/access/dataExport.authz.test.ts). Same-origin only.
// Synthetic data only.

const currentParent = vi.fn();
const createChildDataArchive = vi.fn();
const log = vi.fn();
const db = { synthetic: true };
const media = { bucket: {}, signingSecret: "synthetic" };
vi.mock("@/lib/auth", () => ({ currentParent: () => currentParent() }));
vi.mock("@/lib/bindings", () => ({ getBindings: async () => ({ db, media, appEnv: "local" }) }));
vi.mock("@/lib/log", () => ({ serverLog: { log: (...args: unknown[]) => log(...args) }, errorName: (e: unknown) => (e instanceof Error ? e.name : "unknown") }));
vi.mock("@storybook-studio/db/access", async (original) => ({
  ...(await original<typeof import("@storybook-studio/db/access")>()),
  createChildDataArchive: (...args: unknown[]) => createChildDataArchive(...args),
}));

const { AccessDeniedError, ArchiveInterruptedError, ArchiveRateLimitedError, ArchiveTooLargeError } = await import("@storybook-studio/db/access");
const { POST } = await import("./route");

const origin = "http://localhost:3000";
const parentA = { kind: "parent", parentUserId: "parent-a", familyId: "fam-a", grownUpPinVerified: true } as const;
const request = (from: string | null = origin) =>
  new Request(`${origin}/settings/privacy/export/archive`, { method: "POST", headers: from === null ? {} : { origin: from } });
const archive = { exportId: "00000000-0000-4000-8000-000000000001", url: "/settings/privacy/export/archive/v1.synthetic.token", expiresAt: new Date(), byteSize: 10, files: 1 };

beforeEach(() => {
  currentParent.mockReset();
  createChildDataArchive.mockReset();
  log.mockReset();
  createChildDataArchive.mockResolvedValue(archive);
});

describe("POST /settings/privacy/export/archive", () => {
  it("allowed: makes the session family's ZIP and sends the browser to its signed URL", async () => {
    currentParent.mockResolvedValue(parentA);
    const response = await POST(request());
    expect(createChildDataArchive).toHaveBeenCalledWith({ db, actor: parentA }, media, "fam-a");
    expect(response.status).toBe(303);
    expect(response.headers.get("Location")).toBe(`${origin}${archive.url}`);
    // Counts only: never the token.
    expect(JSON.stringify(log.mock.calls)).not.toContain("synthetic.token");
  });

  it("denied: a cross-site or origin-less post is refused before anything runs", async () => {
    currentParent.mockResolvedValue(parentA);
    for (const from of ["https://elsewhere.example.test", null]) {
      expect((await POST(request(from))).status).toBe(403);
    }
    expect(createChildDataArchive).not.toHaveBeenCalled();
  });

  it("denied: without a verified session (or in kid mode), it goes to sign-in", async () => {
    currentParent.mockResolvedValue(null);
    const response = await POST(request());
    expect(response.headers.get("Location")).toBe(`${origin}/sign-in`);
    expect(createChildDataArchive).not.toHaveBeenCalled();
  });

  it("denied: a closed grown-up PIN gate sends the parent back to unlock it", async () => {
    currentParent.mockResolvedValue({ ...parentA, grownUpPinVerified: false });
    createChildDataArchive.mockRejectedValue(new AccessDeniedError("grown_up_pin_required"));
    const response = await POST(request());
    expect(response.headers.get("Location")).toBe(`${origin}/settings/privacy?exportError=pin#download`);
  });

  it("cross-family: only the session's family, and a policy denial makes nothing", async () => {
    const parentB = { ...parentA, parentUserId: "parent-b", familyId: "fam-b" };
    currentParent.mockResolvedValue(parentB);
    createChildDataArchive.mockRejectedValue(new AccessDeniedError("outside_family"));
    const response = await POST(request());
    expect(createChildDataArchive).toHaveBeenCalledWith({ db, actor: parentB }, media, "fam-b");
    expect(response.headers.get("Location")).toBe(`${origin}/settings/privacy?exportError=failed#download`);
    expect(log).toHaveBeenCalledWith("warn", "privacy.archive_refused", { error: "AccessDeniedError", reason: "outside_family" });
  });

  it("too large or too many today: a plain message back on the dashboard", async () => {
    currentParent.mockResolvedValue(parentA);
    createChildDataArchive.mockRejectedValueOnce(new ArchiveTooLargeError());
    expect((await POST(request())).headers.get("Location")).toBe(`${origin}/settings/privacy?exportError=too_large#download`);
    createChildDataArchive.mockRejectedValueOnce(new ArchiveRateLimitedError());
    expect((await POST(request())).headers.get("Location")).toBe(`${origin}/settings/privacy?exportError=rate_limited#download`);
    createChildDataArchive.mockRejectedValueOnce(new ArchiveInterruptedError());
    expect((await POST(request())).headers.get("Location")).toBe(`${origin}/settings/privacy?exportError=failed#download`);
  });
});
