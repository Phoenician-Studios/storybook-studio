import { describe, expect, it } from "vitest";
import { isMediaKey, newMediaKey } from "../src/access/media/keys";
import { importSigningKey, maxSignedUrlTtlMs, signedUrlTtlMs, signGrant, verifyToken } from "../src/access/media/tokens";

// Unit tests for media tokens and object keys (SS-32). Synthetic data only.

const secret = btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32))));
const now = Date.UTC(2026, 0, 1);
const aid = crypto.randomUUID();

describe("media tokens", () => {
  it("round-trips a grant that expires in minutes", async () => {
    const key = await importSigningKey(secret);
    const grant = { op: "get" as const, aid, key: newMediaKey("drawing"), exp: now + signedUrlTtlMs };
    const result = await verifyToken(key, await signGrant(key, grant), now);
    expect(result).toEqual({ ok: true, grant });
    expect(signedUrlTtlMs).toBe(5 * 60 * 1000);
  });

  it("refuses a token at or after its expiry", async () => {
    const key = await importSigningKey(secret);
    const token = await signGrant(key, { op: "get", aid, key: newMediaKey("drawing"), exp: now + 1000 });
    expect(await verifyToken(key, token, now + 1000)).toEqual({ ok: false, reason: "expired" });
  });

  it("refuses a validly signed token that lives longer than the maximum TTL", async () => {
    const key = await importSigningKey(secret);
    const token = await signGrant(key, { op: "get", aid, key: newMediaKey("drawing"), exp: now + maxSignedUrlTtlMs + 1 });
    expect(await verifyToken(key, token, now)).toEqual({ ok: false, reason: "expired" });
  });

  it("refuses a signed grant for a key this module couldn't have made", async () => {
    const key = await importSigningKey(secret);
    for (const objectKey of ["raw/../../etc", "family-a/photo.png", "media/not-a-uuid"]) {
      const token = await signGrant(key, { op: "get", aid, key: objectKey, exp: now + 1000 });
      expect(await verifyToken(key, token, now)).toEqual({ ok: false, reason: "malformed" });
    }
  });

  it("needs a base64 secret of at least 32 bytes", async () => {
    for (const bad of [undefined, "", "not base64!", btoa("x".repeat(31))]) {
      await expect(importSigningKey(bad)).rejects.toThrow("Media storage is not configured");
    }
  });
});

describe("media keys", () => {
  it("are a prefix and a random UUID, raw uploads under raw/", () => {
    expect(newMediaKey("upload")).toMatch(/^raw\//);
    for (const kind of ["drawing", "narration", "print_pdf", "author_image"] as const) expect(newMediaKey(kind)).toMatch(/^media\//);
    expect(isMediaKey(newMediaKey("drawing"))).toBe(true);
    expect(newMediaKey("drawing")).not.toBe(newMediaKey("drawing"));
  });
});
