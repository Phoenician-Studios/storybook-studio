import { describe, expect, it } from "vitest";
import { childPinPattern, hashChildPin, verifyChildPin } from "../src/access/childPin";

// Unit tests for child PIN hashing (SS-63). Synthetic PINs only.

describe("child PIN hashing", () => {
  it("hashes with PBKDF2-SHA256, a random salt and no trace of the PIN", async () => {
    const a = await hashChildPin("4821");
    const b = await hashChildPin("4821");
    expect(a).toMatch(/^pbkdf2-sha256\$100000\$[A-Za-z0-9_-]{22}\$[A-Za-z0-9_-]{43}$/);
    expect(a).not.toBe(b);
    // The format above already proves it is a hash; a substring check would flake on random base64.
    expect(a).not.toBe("4821");
  });

  it("verifies the right PIN and rejects a wrong one", async () => {
    const stored = await hashChildPin("0007");
    expect(await verifyChildPin("0007", stored)).toBe(true);
    expect(await verifyChildPin("0008", stored)).toBe(false);
    expect(await verifyChildPin("", stored)).toBe(false);
  });

  it("rejects malformed or tampered hashes instead of throwing", async () => {
    const stored = await hashChildPin("1234");
    const [, , salt, hash] = stored.split("$");
    for (const bad of ["", "hash:synthetic", `md5$1$${salt}$${hash}`, `pbkdf2-sha256$0$${salt}$${hash}`, `pbkdf2-sha256$999999999$${salt}$${hash}`, `pbkdf2-sha256$100000$!!!$${hash}`, `pbkdf2-sha256$100000$${salt}$AAAA`]) {
      expect(await verifyChildPin("1234", bad)).toBe(false);
    }
  });

  it("accepts exactly 4 digits", () => {
    for (const ok of ["0000", "1234", "9999"]) expect(childPinPattern.test(ok)).toBe(true);
    for (const bad of ["123", "12345", "12a4", " 1234", "１２３４"]) expect(childPinPattern.test(bad)).toBe(false);
  });
});
