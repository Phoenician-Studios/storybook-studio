import { beforeEach, describe, expect, it, vi } from "vitest";

// Route authorization test for /admin/api/enroll (SS-171). The link's token
// is the only credential: who it belongs to, expiry, single use and the TOTP
// check are tested on a local D1 (packages/db/test/access/staffAuth.authz.test.ts).
// Here: same-origin only, zod at the boundary, generic refusals, fail closed.

const startStaffEnrollment = vi.fn();
const completeStaffEnrollment = vi.fn();
const getStaffAuth = vi.fn();
vi.mock("@/lib/staff/session", () => ({ getStaffAuth: () => getStaffAuth() }));
vi.mock("@storybook-studio/db/access", async (original) => ({
  ...(await original<typeof import("@storybook-studio/db/access")>()),
  startStaffEnrollment: (...args: unknown[]) => startStaffEnrollment(...args),
  completeStaffEnrollment: (...args: unknown[]) => completeStaffEnrollment(...args),
}));

const { POST } = await import("./route");
const { StaffAuthNotConfiguredError, StaffEnrollmentRefusedError } = await import("@storybook-studio/db/access");

const origin = "https://app.example.test";
const token = "t".repeat(43);

beforeEach(() => {
  startStaffEnrollment.mockReset();
  completeStaffEnrollment.mockReset();
  getStaffAuth.mockReset();
  getStaffAuth.mockResolvedValue({ auth: {}, db: {}, config: { baseURL: origin, secret: "synthetic-staff-secret" } });
});

const post = (body: unknown, headers: Record<string, string> = { origin }) =>
  new Request(`${origin}/admin/api/enroll`, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body) });

describe("/admin/api/enroll", () => {
  it("allowed: the link's holder starts and completes enrollment; answers are no-store", async () => {
    startStaffEnrollment.mockResolvedValue({ handle: "staff-one", totpUri: "otpauth://totp/x", setupKey: "ABC", expiresAt: new Date(0) });
    const start = await POST(post({ step: "start", token }));
    expect(start.status).toBe(200);
    expect(start.headers.get("cache-control")).toBe("no-store");
    completeStaffEnrollment.mockResolvedValue({ handle: "staff-one", recoveryCodes: ["AAAA-BBBB-CCCC-DDDD"] });
    const done = await POST(post({ step: "complete", token, password: "synthetic staff passphrase", code: "123456" }));
    expect(await done.json()).toEqual({ handle: "staff-one", recoveryCodes: ["AAAA-BBBB-CCCC-DDDD"] });
    expect(completeStaffEnrollment.mock.calls[0]?.[3]).toBe("synthetic-staff-secret");
  });

  it("denied: another origin (cross-site), a missing origin, or a malformed body", async () => {
    expect((await POST(post({ step: "start", token }, { origin: "https://evil.example.test" }))).status).toBe(403);
    expect((await POST(post({ step: "start", token }, {}))).status).toBe(403);
    expect((await POST(post({ step: "start", token, staffId: "someone" }))).status).toBe(400);
    expect((await POST(post({ step: "complete", token }))).status).toBe(400);
    expect(startStaffEnrollment).not.toHaveBeenCalled();
  });

  it("denied: an invalid, used or expired link, a wrong code and a weak password get generic codes", async () => {
    for (const reason of ["invalid_link", "invalid_code", "weak_password"] as const) {
      completeStaffEnrollment.mockRejectedValueOnce(new StaffEnrollmentRefusedError(reason));
      const response = await POST(post({ step: "complete", token, password: "x", code: "000000" }));
      expect(response.status).toBe(400);
      expect(await response.json()).toEqual({ code: reason.toUpperCase() });
    }
  });

  it("fails closed with a 503 when staff auth isn't configured", async () => {
    getStaffAuth.mockRejectedValue(new StaffAuthNotConfiguredError(["STAFF_AUTH_SECRET"]));
    const response = await POST(post({ step: "start", token }));
    expect(response.status).toBe(503);
    expect(JSON.stringify(await response.json())).not.toContain("STAFF");
  });
});
