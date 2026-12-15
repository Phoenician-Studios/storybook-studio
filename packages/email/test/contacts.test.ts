import { describe, expect, it } from "vitest";
import { createPlunkContacts, createPlunkSender, EmailConfigError, EmailContactError, emailContactsFor, plunkApiBase, type FetchLike } from "../src/index";

// The Plunk contact deleter (SS-180) against a fake Plunk: no real call, ever
// (CLAUDE.md; CI has no key). Synthetic addresses only.

const key = "sk_plunk_synthetictestkey0000";
const config = { provider: "plunk" as const, secretKey: key, from: "hello@mail.example.test" };
const address = "Parent-Synthetic@Example.test";

interface Call {
  readonly url: string;
  readonly method: string;
  readonly headers: Record<string, string>;
  readonly body: unknown;
}

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

/** A fake Plunk project holding these contacts. Search is a case-insensitive substring match, as in Plunk's source. */
function fakePlunk(contacts: { id: string; email: string }[], options: { pageSize?: number; deleteStatus?: number; listStatus?: number } = {}) {
  const calls: Call[] = [];
  const store = [...contacts];
  const f: FetchLike = async (url, init) => {
    calls.push({ url, method: init.method ?? "GET", headers: init.headers as Record<string, string>, body: init.body });
    const u = new URL(url);
    if (init.method === "GET" && u.pathname === "/contacts") {
      if (options.listStatus) return json(options.listStatus, { success: false, error: { code: "RATE_LIMIT_EXCEEDED", message: "slow down", statusCode: options.listStatus } });
      const search = (u.searchParams.get("search") ?? "").toLowerCase();
      const matches = store.filter((c) => c.email.toLowerCase().includes(search));
      const size = options.pageSize ?? 100;
      const start = u.searchParams.has("cursor") ? matches.findIndex((c) => c.id === u.searchParams.get("cursor")) + 1 : 0;
      const page = matches.slice(start, start + size);
      const hasMore = start + size < matches.length;
      return json(200, { data: page.map((c) => ({ ...c, subscribed: false, createdAt: "2026-01-01T00:00:00.000Z" })), total: 0, cursor: hasMore ? page[page.length - 1]?.id : null, hasMore });
    }
    const del = /^\/contacts\/([^/]+)$/.exec(u.pathname);
    if (init.method === "DELETE" && del) {
      if (options.deleteStatus) return json(options.deleteStatus, { success: false, error: { code: "INTERNAL_SERVER_ERROR", message: "x", statusCode: options.deleteStatus } });
      const i = store.findIndex((c) => c.id === decodeURIComponent(del[1] ?? ""));
      if (i < 0) return json(404, { success: false, error: { code: "RESOURCE_NOT_FOUND", message: "Contact not found", statusCode: 404 } });
      store.splice(i, 1);
      return new Response(null, { status: 204 });
    }
    return json(404, { success: false, error: { code: "RESOURCE_NOT_FOUND", message: "Unknown route", statusCode: 404 } });
  };
  return { fetch: f, calls, store };
}

describe("createPlunkContacts (SS-180)", () => {
  it("finds the exact address (any case) and deletes only that contact, with the secret key", async () => {
    const plunk = fakePlunk([
      { id: "c1", email: "parent-synthetic@example.test" },
      { id: "c2", email: "other-parent-synthetic@example.test" },
      { id: "c3", email: "parent-synthetic@example.test.other" },
    ]);
    const contacts = createPlunkContacts(config, { fetch: plunk.fetch });
    expect(contacts.provider).toBe("plunk");
    expect(await contacts.deleteContact(address)).toBe("deleted");
    expect(plunk.store.map((c) => c.id)).toEqual(["c2", "c3"]);
    const [search, del] = plunk.calls;
    expect(search?.method).toBe("GET");
    expect(new URL(search?.url ?? "").origin).toBe(plunkApiBase);
    expect(new URL(search?.url ?? "").searchParams.get("search")).toBe("parent-synthetic@example.test");
    expect(del).toMatchObject({ method: "DELETE", url: `${plunkApiBase}/contacts/c1`, body: undefined });
    for (const call of plunk.calls) expect(call.headers.Authorization).toBe(`Bearer ${key}`);
    expect(plunk.calls).toHaveLength(2);
  });

  it("is idempotent: no contact, or one already deleted, is not_found", async () => {
    const plunk = fakePlunk([{ id: "c1", email: "parent-synthetic@example.test" }]);
    const contacts = createPlunkContacts(config, { fetch: plunk.fetch });
    expect(await contacts.deleteContact(address)).toBe("deleted");
    expect(await contacts.deleteContact(address)).toBe("not_found");
    expect(await createPlunkContacts(config, { fetch: fakePlunk([]).fetch }).deleteContact("nobody-synthetic@example.test")).toBe("not_found");
  });

  it("treats a 404 on the delete (deleted in between) as done", async () => {
    const plunk = fakePlunk([{ id: "c1", email: "parent-synthetic@example.test" }], { deleteStatus: 404 });
    expect(await createPlunkContacts(config, { fetch: plunk.fetch }).deleteContact(address)).toBe("not_found");
  });

  it("follows the cursor across pages", async () => {
    const many = Array.from({ length: 5 }, (_, i) => ({ id: `n${i}`, email: `x${i}-parent-synthetic@example.test` }));
    const plunk = fakePlunk([...many, { id: "c9", email: "parent-synthetic@example.test" }], { pageSize: 2 });
    expect(await createPlunkContacts(config, { fetch: plunk.fetch }).deleteContact(address)).toBe("deleted");
    expect(plunk.store.map((c) => c.id)).not.toContain("c9");
    expect(plunk.calls.filter((c) => c.method === "GET")).toHaveLength(3);
  });

  it("refuses rather than miss a contact when a search never ends", async () => {
    const many = Array.from({ length: 30 }, (_, i) => ({ id: `n${i}`, email: `x${i}-parent-synthetic@example.test` }));
    const plunk = fakePlunk(many, { pageSize: 1 });
    await expect(createPlunkContacts(config, { fetch: plunk.fetch }).deleteContact(address)).rejects.toMatchObject({ name: "EmailContactError", code: "TOO_MANY_MATCHES", retryable: false });
    expect(plunk.calls.some((c) => c.method === "DELETE")).toBe(false);
  });

  it("throws typed, retryable errors with no address in them", async () => {
    const rateLimited = createPlunkContacts(config, { fetch: fakePlunk([], { listStatus: 429 }).fetch });
    const err = await rateLimited.deleteContact(address).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(EmailContactError);
    expect(err).toMatchObject({ status: 429, code: "RATE_LIMIT_EXCEEDED", retryable: true });
    expect(String((err as Error).message)).not.toMatch(/example\.test/i);

    const serverError = createPlunkContacts(config, { fetch: fakePlunk([{ id: "c1", email: "parent-synthetic@example.test" }], { deleteStatus: 500 }).fetch });
    await expect(serverError.deleteContact(address)).rejects.toMatchObject({ status: 500, retryable: true });

    const forbidden = createPlunkContacts(config, { fetch: async () => json(403, { success: false, error: { code: "API_KEY_PERMISSION_DENIED", message: "This API key needs contacts: write." } }) });
    await expect(forbidden.deleteContact(address)).rejects.toMatchObject({ status: 403, code: "API_KEY_PERMISSION_DENIED", retryable: false });

    const offline = createPlunkContacts(config, { fetch: async () => Promise.reject(new TypeError("synthetic network failure")) });
    await expect(offline.deleteContact(address)).rejects.toMatchObject({ status: 0, code: "NETWORK_ERROR", retryable: true });

    const odd = createPlunkContacts(config, { fetch: async () => json(200, { nope: true }) });
    await expect(odd.deleteContact(address)).rejects.toMatchObject({ code: "UNEXPECTED_RESPONSE" });
  });

  it("emailContactsFor follows the email settings: both or neither", () => {
    expect(emailContactsFor({})).toBeUndefined();
    expect(emailContactsFor({ PLUNK_SECRET_KEY: key, EMAIL_FROM: "hello@mail.example.test" })?.provider).toBe("plunk");
    expect(() => emailContactsFor({ PLUNK_SECRET_KEY: key })).toThrow(EmailConfigError);
  });

  it("marks the Plunk sender as one whose recipients get a contact", () => {
    expect(createPlunkSender(config).provider).toBe("plunk");
  });
});
