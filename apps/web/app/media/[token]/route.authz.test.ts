import { beforeEach, describe, expect, it, vi } from "vitest";

// Route authorization test for /media/[token] (SS-32). Whether a token is
// allowed (issued after asset.read / asset.upload, unexpired, untampered, for
// this object and operation) is decided in @storybook-studio/db/access and
// tested there against a local D1 and R2 (packages/db/test/access/media.authz.test.ts),
// including the cross-family cases. Here we check that the route passes the
// token and body through untouched and that every refusal, whatever the
// reason, looks the same to the client. Synthetic data only.

const readSignedMedia = vi.fn();
const writeSignedMedia = vi.fn();

vi.mock("@storybook-studio/db/access", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@storybook-studio/db/access")>()),
  readSignedMedia: (...args: unknown[]) => readSignedMedia(...args),
  writeSignedMedia: (...args: unknown[]) => writeSignedMedia(...args),
}));

const bindings = { db: { synthetic: "db" }, media: { bucket: {}, signingSecret: "synthetic" } };
vi.mock("@/lib/bindings", () => ({ getBindings: async () => bindings }));

const { GET, PUT } = await import("./route");
const { MediaNotConfiguredError } = await import("@storybook-studio/db/access");

const params = (token: string) => ({ params: Promise.resolve({ token }) });

function stream(text: string): ReadableStream<Uint8Array> {
  return new Response(text).body as ReadableStream<Uint8Array>;
}

beforeEach(() => {
  readSignedMedia.mockReset();
  writeSignedMedia.mockReset();
});

function expectSafeHeaders(response: Response) {
  expect(response.headers.get("cache-control")).toBe("private, no-store");
  expect(response.headers.get("x-content-type-options")).toBe("nosniff");
  expect(response.headers.get("content-security-policy")).toBe("default-src 'none'; sandbox");
  expect(response.headers.get("set-cookie")).toBeNull();
}

describe("GET /media/[token]", () => {
  it("serves the object when the data layer allows the token", async () => {
    readSignedMedia.mockResolvedValue({ ok: true, body: stream("synthetic-bytes"), contentType: "image/png", size: 15 });
    const response = await GET(new Request("https://app.example.test/media/tok"), params("tok"));
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("image/png");
    expect(await response.text()).toBe("synthetic-bytes");
    expectSafeHeaders(response);
    expect(readSignedMedia).toHaveBeenCalledWith(bindings.db, bindings.media, "tok");
  });

  it("answers a plain 404 for every refusal, cross-family and expired alike", async () => {
    const bodies = new Set<string>();
    for (const reason of ["bad_signature", "expired", "wrong_operation", "asset_gone", "object_missing"]) {
      readSignedMedia.mockResolvedValueOnce({ ok: false, status: 404, reason });
      const response = await GET(new Request("https://app.example.test/media/x"), params("x"));
      expect(response.status).toBe(404);
      expectSafeHeaders(response);
      const text = await response.text();
      expect(text).not.toContain(reason);
      bodies.add(text);
    }
    expect(bodies.size).toBe(1);
  });

  it("fails closed with a 503 when signing isn't configured, and never leaks errors", async () => {
    readSignedMedia.mockRejectedValueOnce(new MediaNotConfiguredError());
    expect((await GET(new Request("https://app.example.test/media/x"), params("x"))).status).toBe(503);
    readSignedMedia.mockRejectedValueOnce(new Error("internal detail fam-a"));
    const response = await GET(new Request("https://app.example.test/media/x"), params("x"));
    expect(response.status).toBe(500);
    expect(await response.text()).not.toContain("fam-a");
  });
});

describe("PUT /media/[token]", () => {
  it("stores the body when the data layer allows the token", async () => {
    writeSignedMedia.mockResolvedValue({ ok: true, assetId: "synthetic-asset" });
    const request = new Request("https://app.example.test/media/tok", {
      method: "PUT",
      headers: { "content-type": "image/png", "content-length": "4" },
      body: "abcd",
    });
    const response = await PUT(request, params("tok"));
    expect(response.status).toBe(204);
    expectSafeHeaders(response);
    const [db, media, token, upload] = writeSignedMedia.mock.calls[0] ?? [];
    expect([db, media, token]).toEqual([bindings.db, bindings.media, "tok"]);
    expect(upload).toMatchObject({ contentType: "image/png", contentLength: 4 });
  });

  it("maps refusals to 404, 413 and 415 without saying why", async () => {
    for (const [status, reason] of [
      [404, "consent_required"],
      [404, "asset_not_pending"],
      [413, "too_large"],
      [415, "content_type_mismatch"],
    ] as const) {
      writeSignedMedia.mockResolvedValueOnce({ ok: false, status, reason });
      const request = new Request("https://app.example.test/media/x", { method: "PUT", body: "x" });
      const response = await PUT(request, params("x"));
      expect(response.status).toBe(status);
      expect(await response.text()).not.toContain(reason);
    }
  });
});
