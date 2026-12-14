import { describe, expect, it } from "vitest";
import { errorName, isSensitiveKey, REDACTED, scrubFields, scrubString } from "../src";

// Synthetic values only (CLAUDE.md).

describe("isSensitiveKey", () => {
  it.each([
    "email",
    "parentEmail",
    "user_email",
    "pin",
    "pinHash",
    "grownUpPin",
    "password",
    "token",
    "accessToken",
    "apiKey",
    "authorization",
    "cookie",
    "nickname",
    "childNickname",
    "name",
    "firstName",
    "displayName",
    "username",
    "surname",
    "address",
    "shippingAddress",
    "phone",
    "ip",
    "text",
    "storyText",
    "body",
    "message",
    "prompt",
    "title",
    "url",
    "signedUrl",
    "headers",
    "school",
    "location",
  ])("redacts %s", (key) => {
    expect(isSensitiveKey(key)).toBe(true);
  });

  it.each(["event", "jobId", "bookId", "familyId", "queue", "sourceQueue", "attempts", "error", "errorName", "rule", "alert", "count", "messages", "bytes", "status", "queueName", "shipping"])(
    "keeps %s",
    (key) => {
      expect(isSensitiveKey(key)).toBe(false);
    },
  );
});

describe("scrubString", () => {
  it("masks emails, bearer tokens, JWTs, URLs, IPs and opaque tokens", () => {
    expect(scrubString("contact parent.one@example.test now")).toBe("contact [email] now");
    expect(scrubString("Authorization: Bearer abc.def.ghi")).toBe("Authorization: Bearer [token]");
    expect(scrubString("jwt eyJhbGciOi.eyJzdWIiOi.c2lnbmF0dXJl")).toBe("jwt [token]");
    expect(scrubString("GET https://example.test/media/abc?x=1 failed")).toBe("GET [url] failed");
    expect(scrubString("from 203.0.113.7")).toBe("from [ip]");
    expect(scrubString("key Zm9vYmFyYmF6cXV4cXV1eGZvb2JhcmJhenF1eA")).toBe("key [token]");
  });

  it("keeps UUIDs, which are our IDs", () => {
    const id = "6f1c2b9e-1d3a-4c5b-9e8f-0a1b2c3d4e5f";
    expect(scrubString(`book ${id}`)).toBe(`book ${id}`);
  });

  it("truncates long strings", () => {
    expect(scrubString("a ".repeat(300)).length).toBeLessThanOrEqual(201);
  });
});

describe("scrubFields", () => {
  it("redacts sensitive keys at any depth and keeps IDs", () => {
    const out = scrubFields({
      jobId: "job-1",
      email: "parent.one@example.test",
      job: { type: "print.render", bookId: "book-1", nickname: "Sunny Fox" },
      list: [{ pin: "1234" }, "ok"],
    });
    expect(out).toEqual({
      jobId: "job-1",
      email: REDACTED,
      job: { type: "print.render", bookId: "book-1", nickname: REDACTED },
      list: [{ pin: REDACTED }, "ok"],
    });
  });

  it("logs errors by class name, never their message", () => {
    class VendorDown extends Error {
      override name = "VendorDown";
    }
    const out = scrubFields({ error: new VendorDown("child story text here") });
    expect(out).toEqual({ error: "VendorDown" });
    expect(errorName(new Error("secret"))).toBe("Error");
    expect(errorName("oops")).toBe("string");
  });

  it("never serialises class instances, functions or deep nesting", () => {
    const out = scrubFields({ request: new URL("https://example.test/?pin=1234"), deep: { a: { b: { c: { d: { e: 1 } } } } }, fn: () => 1 });
    expect(out.request).toBe("[object]");
    expect(JSON.stringify(out)).not.toContain("1234");
    expect(JSON.stringify(out)).toContain("[truncated]");
    expect(out.fn).toBe("[object]");
  });

  it("drops non-finite numbers and undefined", () => {
    expect(scrubFields({ a: Number.NaN, b: undefined, c: 3 })).toEqual({ a: null, b: null, c: 3 });
  });
});
