import { describe, expect, it, vi } from "vitest";
import { verifyTurnstile } from "./turnstile";

// The server-side Turnstile check (SS-45), against a fake fetch: no real call
// to Cloudflare. Synthetic keys and tokens.

const base = { secretKey: "synthetic-secret", token: "synthetic-token", allowedHostnames: ["app.example.test"], action: "waitlist" };

function answering(body: unknown, status = 200) {
  return vi.fn<typeof fetch>(async () => new Response(JSON.stringify(body), { status }));
}

describe("verifyTurnstile", () => {
  it("verified: Cloudflare says yes, for our hostname and this form's action; sends the secret and the token only", async () => {
    const fetch = answering({ success: true, hostname: "app.example.test", action: "waitlist" });
    expect(await verifyTurnstile({ ...base, fetch })).toBe("verified");
    expect(fetch).toHaveBeenCalledTimes(1);
    const [url, init] = fetch.mock.calls[0]!;
    expect(url).toBe("https://challenges.cloudflare.com/turnstile/v0/siteverify");
    expect(init?.method).toBe("POST");
    expect(JSON.parse(String(init?.body))).toEqual({ secret: "synthetic-secret", response: "synthetic-token" });
  });

  it("rejected: Cloudflare says no", async () => {
    expect(await verifyTurnstile({ ...base, fetch: answering({ success: false, "error-codes": ["timeout-or-duplicate"] }) })).toBe("rejected");
  });

  it("rejected: a token issued on another hostname or for another form", async () => {
    expect(await verifyTurnstile({ ...base, fetch: answering({ success: true, hostname: "evil.example.test", action: "waitlist" }) })).toBe("rejected");
    expect(await verifyTurnstile({ ...base, fetch: answering({ success: true, hostname: "app.example.test", action: "sign-up" }) })).toBe("rejected");
    expect(await verifyTurnstile({ ...base, fetch: answering({ success: true }) })).toBe("rejected");
  });

  it("rejected without a call: no token, or something that isn't one", async () => {
    const fetch = answering({ success: true });
    for (const token of [undefined, null, "", 7, "x".repeat(2049)]) expect(await verifyTurnstile({ ...base, token, fetch })).toBe("rejected");
    expect(fetch).not.toHaveBeenCalled();
  });

  it("local test keys: with no hostnames to check, a success is enough", async () => {
    expect(await verifyTurnstile({ ...base, allowedHostnames: [], fetch: answering({ success: true, hostname: "example.com" }) })).toBe("verified");
    expect(await verifyTurnstile({ ...base, allowedHostnames: [], fetch: answering({ success: false }) })).toBe("rejected");
  });

  it("unavailable (the caller fails closed): a network error, a bad status or an answer that isn't the expected JSON", async () => {
    const failing = vi.fn(async () => Promise.reject(new Error("synthetic network error")));
    expect(await verifyTurnstile({ ...base, fetch: failing })).toBe("unavailable");
    expect(await verifyTurnstile({ ...base, fetch: answering({ success: true, hostname: "app.example.test", action: "waitlist" }, 500) })).toBe("unavailable");
    expect(await verifyTurnstile({ ...base, fetch: answering("ok") })).toBe("unavailable");
    expect(await verifyTurnstile({ ...base, fetch: vi.fn(async () => new Response("<html>", { status: 200 })) })).toBe("unavailable");
  });
});
