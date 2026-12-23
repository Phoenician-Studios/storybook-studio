import { afterEach, describe, expect, it, vi } from "vitest";
import { startGoogleSignIn } from "./authApi";

// "Continue with Google" in the browser (SS-213): asks our own server for the
// address, with the Turnstile token, and follows it only to Google's sign-in.

function answering(response: () => Response) {
  const fetch = vi.fn<(url: string, init: RequestInit) => Promise<Response>>(async () => response());
  vi.stubGlobal("fetch", fetch);
  return fetch;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("startGoogleSignIn", () => {
  it("sends the Turnstile token to our own server and returns Google's address", async () => {
    const url = "https://accounts.google.com/o/oauth2/v2/auth?state=s";
    const fetch = answering(() => Response.json({ url, redirect: true }));
    expect(await startGoogleSignIn("synthetic-token")).toEqual({ ok: true, url });
    const [path, init] = fetch.mock.calls[0] ?? [];
    expect(path).toBe("/api/auth/sign-in/social");
    expect(init?.headers).toMatchObject({ "x-captcha-response": "synthetic-token" });
  });

  it("refuses any address that isn't Google's sign-in", async () => {
    for (const url of ["https://accounts.google.com.evil.example.test/", "javascript:alert(1)", "/family", undefined]) {
      answering(() => Response.json({ url }));
      expect(await startGoogleSignIn("synthetic-token")).toMatchObject({ ok: false });
    }
  });

  it("gives a plain message when the server refuses", async () => {
    answering(() => Response.json({ code: "VERIFICATION_FAILED" }, { status: 403 }));
    expect(await startGoogleSignIn("synthetic-token")).toMatchObject({ ok: false, message: "The security check didn't go through. Please try again." });
  });
});
