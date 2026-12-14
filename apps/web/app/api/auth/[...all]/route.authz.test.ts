import { beforeEach, describe, expect, it, vi } from "vitest";

// Route authorization test for /api/auth/* (SS-60). What a request may do
// (Turnstile, email verification, origin checks, which family a session
// belongs to) is decided in @storybook-studio/db/access and tested there end
// to end against a local D1, cross-family cases included
// (packages/db/test/access/auth.authz.test.ts). Here we check that the route
// passes requests through untouched, never caches, and fails closed without
// leaking details. Synthetic data only.

const handler = vi.fn<(request: Request) => Promise<Response>>();
const getParentAuth = vi.fn();
const getKidModeState = vi.fn();
vi.mock("@/lib/auth", () => ({ getParentAuth: () => getParentAuth() }));
vi.mock("@storybook-studio/db/access", async (original) => ({
  ...(await original<typeof import("@storybook-studio/db/access")>()),
  getKidModeState: (...args: unknown[]) => getKidModeState(...args),
}));

const { GET, POST } = await import("./route");
const { AuthNotConfiguredError } = await import("@storybook-studio/db/access");

beforeEach(() => {
  handler.mockReset();
  getParentAuth.mockReset();
  getParentAuth.mockResolvedValue({ auth: { handler }, db: {} });
  getKidModeState.mockReset();
  getKidModeState.mockResolvedValue({ state: "parent" });
});

const request = (path: string, init?: RequestInit) => new Request(`https://app.example.test/api/auth${path}`, init);

describe("/api/auth/*", () => {
  it("allowed: hands the request to Better Auth unchanged and marks the answer no-store", async () => {
    handler.mockResolvedValue(Response.json({ ok: true }, { headers: { "set-cookie": "storybook-staging.session_token=s; HttpOnly" } }));
    const incoming = request("/sign-in/email", { method: "POST", body: "{}", headers: { "x-captcha-response": "t" } });
    const response = await POST(incoming);
    expect(handler).toHaveBeenCalledWith(incoming);
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(response.headers.get("set-cookie")).toContain("HttpOnly");
  });

  it("denied: passes Better Auth's refusals (bad Turnstile token, unverified email, another family's session) through as they are", async () => {
    for (const status of [400, 401, 403]) {
      handler.mockResolvedValueOnce(Response.json({ code: "REFUSED" }, { status }));
      const response = await GET(request("/get-session"));
      expect(response.status).toBe(status);
      expect(response.headers.get("cache-control")).toBe("no-store");
    }
  });

  it("cross-family: every request builds its auth from that request's bindings, never from a shared session", async () => {
    handler.mockResolvedValue(Response.json(null));
    await GET(request("/get-session", { headers: { cookie: "a=1" } }));
    await GET(request("/get-session", { headers: { cookie: "b=2" } }));
    expect(getParentAuth).toHaveBeenCalledTimes(2);
    expect(handler.mock.calls.map(([r]) => r.headers.get("cookie"))).toEqual(["a=1", "b=2"]);
  });

  it("fails closed with a 503 when a setting is missing, without naming it", async () => {
    getParentAuth.mockRejectedValue(new AuthNotConfiguredError(["BETTER_AUTH_SECRET"]));
    const response = await POST(request("/sign-up/email", { method: "POST", body: "{}" }));
    expect(response.status).toBe(503);
    expect(await response.text()).not.toContain("BETTER_AUTH_SECRET");
    expect(handler).not.toHaveBeenCalled();
  });

  it("answers a generic 500 when Better Auth throws, with no internal detail", async () => {
    handler.mockRejectedValue(new Error("internal detail fam-a parent-a@example.test"));
    const response = await POST(request("/sign-in/email", { method: "POST", body: "{}" }));
    expect(response.status).toBe(500);
    const text = await response.text();
    expect(text).not.toContain("fam-a");
    expect(text).not.toContain("example.test");
  });

  it("denied: in kid mode (SS-64) only sign-out answers, so a child can't read or change the parent account", async () => {
    getKidModeState.mockResolvedValue({ state: "kid_mode", child: { kind: "child", childProfileId: "child-a", familyId: "fam-a", parentUserId: "parent-a" } });
    for (const [path, method] of [["/get-session", "GET"], ["/sign-in/email", "POST"], ["/change-password", "POST"], ["/list-sessions", "GET"]] as const) {
      const response = await (method === "GET" ? GET : POST)(request(path, { method, body: method === "POST" ? "{}" : undefined }));
      expect(response.status).toBe(403);
      expect(response.headers.get("cache-control")).toBe("no-store");
      expect(await response.text()).not.toMatch(/fam-a|parent-a|child-a/);
    }
    expect(handler).not.toHaveBeenCalled();

    handler.mockResolvedValue(Response.json({ success: true }));
    const signOut = request("/sign-out", { method: "POST", body: "{}" });
    expect((await POST(signOut)).status).toBe(200);
    expect(handler).toHaveBeenCalledWith(signOut);
  });

  it("cross-family: the kid-mode check reads this request's own cookie", async () => {
    handler.mockResolvedValue(Response.json(null));
    await GET(request("/get-session", { headers: { cookie: "storybook-local.session_token=b" } }));
    expect((getKidModeState.mock.calls[0]?.[2] as Headers).get("cookie")).toBe("storybook-local.session_token=b");
  });
});
