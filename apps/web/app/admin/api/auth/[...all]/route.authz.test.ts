import { beforeEach, describe, expect, it, vi } from "vitest";

// Route authorization test for /admin/api/auth/* (SS-171). Who may sign in
// (no sign-up, TOTP required, Turnstile, the lockout, staff and parent
// sessions kept apart) is decided in @storybook-studio/db/access and tested
// end to end on a local D1 (packages/db/test/access/staffAuth.authz.test.ts).
// Here: only the allowlisted endpoints reach Better Auth, answers are never
// cached, and the route fails closed without details. Synthetic data only.

const handler = vi.fn<(request: Request) => Promise<Response>>();
const getStaffAuth = vi.fn();
vi.mock("@/lib/staff/session", () => ({ getStaffAuth: () => getStaffAuth() }));

const { GET, POST } = await import("./route");
const { StaffAuthNotConfiguredError } = await import("@storybook-studio/db/access");

beforeEach(() => {
  handler.mockReset();
  getStaffAuth.mockReset();
  getStaffAuth.mockResolvedValue({ auth: { handler }, db: {}, config: {} });
});

const request = (path: string, init: RequestInit = { method: "POST", body: "{}" }) => new Request(`https://app.example.test/admin/api/auth${path}`, init);

describe("/admin/api/auth/*", () => {
  it("allowed: forwards sign-in, the second factor and sign-out unchanged, no-store", async () => {
    for (const path of ["/sign-in/email", "/two-factor/verify-totp", "/two-factor/verify-backup-code", "/sign-out"]) {
      handler.mockResolvedValueOnce(Response.json({ ok: true }));
      const incoming = request(path);
      const response = await POST(incoming);
      expect(handler).toHaveBeenLastCalledWith(incoming);
      expect(response.status, path).toBe(200);
      expect(response.headers.get("cache-control")).toBe("no-store");
    }
  });

  it("denied: sign-up, session reads, two-factor changes and any GET never reach Better Auth (404)", async () => {
    for (const path of ["/sign-up/email", "/get-session", "/list-sessions", "/two-factor/enable", "/two-factor/disable", "/two-factor/view-backup-codes", "/change-password"]) {
      const response = await POST(request(path));
      expect(response.status, path).toBe(404);
    }
    expect((await GET(request("/sign-in/email", { method: "GET" }))).status).toBe(404);
    expect(handler).not.toHaveBeenCalled();
  });

  it("denied: passes Better Auth's refusals (wrong password or code, Turnstile, lockout) through as they are", async () => {
    for (const status of [400, 401, 403, 429]) {
      handler.mockResolvedValueOnce(Response.json({ code: "REFUSED" }, { status }));
      expect((await POST(request("/sign-in/email"))).status).toBe(status);
    }
  });

  it("parents, children and other families: each request builds staff auth from its own bindings; a parent cookie is just forwarded and refused inside", async () => {
    handler.mockResolvedValue(Response.json({ code: "INVALID_TWO_FACTOR_COOKIE" }, { status: 401 }));
    await POST(request("/two-factor/verify-totp", { method: "POST", body: "{}", headers: { cookie: "storybook-staging.session_token=parent" } }));
    await POST(request("/two-factor/verify-totp", { method: "POST", body: "{}", headers: { cookie: "storybook-staging.session_token=other-family" } }));
    expect(getStaffAuth).toHaveBeenCalledTimes(2);
  });

  it("fails closed with a 503 and no details when a setting is missing", async () => {
    getStaffAuth.mockRejectedValue(new StaffAuthNotConfiguredError(["STAFF_AUTH_SECRET"]));
    const response = await POST(request("/sign-in/email"));
    expect(response.status).toBe(503);
    expect(JSON.stringify(await response.json())).not.toContain("STAFF_AUTH_SECRET");
    getStaffAuth.mockRejectedValue(new Error("synthetic"));
    expect((await POST(request("/sign-in/email"))).status).toBe(503);
    expect(handler).not.toHaveBeenCalled();
  });

  it("a Better Auth crash is a generic 500", async () => {
    handler.mockRejectedValue(new Error("synthetic"));
    const response = await POST(request("/sign-in/email"));
    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({ code: "AUTH_ERROR", message: "Something went wrong." });
  });
});
