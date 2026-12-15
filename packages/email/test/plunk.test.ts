import { describe, expect, it } from "vitest";
import {
  createPlunkSender,
  EmailConfigError,
  EmailSendError,
  emailTransportFor,
  plunkApiBase,
  readEmailConfig,
  type EmailMessage,
  type FetchLike,
} from "../src/index";

// The Plunk adapter against a fake fetch: no real Plunk call, ever (CLAUDE.md;
// CI has no key). Synthetic addresses and copy only.

const key = "sk_plunk_synthetictestkey0000";
const config = { provider: "plunk" as const, secretKey: key, from: "hello@mail.example.test" };
const message: EmailMessage = {
  to: "parent-synthetic@example.test",
  subject: "A Storybook Studio draft will be deleted soon",
  text: "A draft book in your account hasn't been edited.",
  html: "<p>A draft book in your account hasn&#39;t been edited.</p>",
};

interface Call {
  readonly url: string;
  readonly init: RequestInit;
}

function fakeFetch(respond: () => Response | Promise<Response>): FetchLike & { readonly calls: Call[] } {
  const calls: Call[] = [];
  const f = async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    return respond();
  };
  return Object.assign(f, { calls });
}

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const queued = () => json(200, { success: true, data: { emails: [{ contact: { id: "c1", email: message.to }, email: "e1", status: "queued" }], timestamp: "2026-12-15T00:00:00.000Z" } });

describe("createPlunkSender", () => {
  it("posts one email to /v1/send with the secret key, the HTML body and subscribed: false", async () => {
    const f = fakeFetch(queued);
    await createPlunkSender(config, { fetch: f }).send(message);
    expect(f.calls).toHaveLength(1);
    const call = f.calls[0]!;
    expect(call.url).toBe(`${plunkApiBase}/v1/send`);
    expect(call.init.method).toBe("POST");
    expect(call.init.headers).toMatchObject({ Authorization: `Bearer ${key}`, "Content-Type": "application/json" });
    expect(JSON.parse(String(call.init.body))).toEqual({
      to: message.to,
      from: { name: "Storybook Studio", email: config.from },
      subject: message.subject,
      body: message.html,
      subscribed: false,
    });
  });

  it("sends nothing beyond the message: no contact data, headers or attachments", async () => {
    const f = fakeFetch(queued);
    await createPlunkSender(config, { fetch: f }).send(message);
    const body = JSON.parse(String(f.calls[0]!.init.body)) as Record<string, unknown>;
    expect(Object.keys(body).sort()).toEqual(["body", "from", "subject", "subscribed", "to"]);
  });

  it("accepts a scheduled email", async () => {
    const f = fakeFetch(() => json(200, { success: true, data: { emails: [{ status: "scheduled" }] } }));
    await expect(createPlunkSender(config, { fetch: f }).send(message)).resolves.toBeUndefined();
  });

  it.each([
    [429, "RATE_LIMIT_EXCEEDED", true],
    [500, "INTERNAL_SERVER_ERROR", true],
    [401, "INVALID_API_KEY", false],
    [403, "FORBIDDEN", false],
    [422, "VALIDATION_ERROR", false],
  ])("a %i (%s) throws EmailSendError with the code, retryable=%s", async (status, code, retryable) => {
    const f = fakeFetch(() => json(status, { success: false, error: { code, message: `about ${message.to}`, statusCode: status } }));
    const error = await createPlunkSender(config, { fetch: f })
      .send(message)
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(EmailSendError);
    expect(error).toMatchObject({ status, code, retryable });
  });

  it("never puts the address, subject, body or key in the error", async () => {
    const f = fakeFetch(() => json(422, { success: false, error: { code: "VALIDATION_ERROR", message: `bad ${message.to} ${key}` } }));
    const error = (await createPlunkSender(config, { fetch: f })
      .send(message)
      .catch((e: unknown) => e)) as Error;
    const shown = `${error.message} ${JSON.stringify(error)}`;
    for (const secret of [message.to, message.subject, message.html, key]) expect(shown).not.toContain(secret);
  });

  it("a network failure or timeout throws a retryable EmailSendError", async () => {
    const f: FetchLike = () => Promise.reject(new TypeError("synthetic network failure"));
    await expect(createPlunkSender(config, { fetch: f }).send(message)).rejects.toMatchObject({ name: "EmailSendError", status: 0, code: "NETWORK_ERROR", retryable: true });
  });

  it("a 200 that isn't Plunk's success envelope throws", async () => {
    const f = fakeFetch(() => json(200, { ok: true }));
    await expect(createPlunkSender(config, { fetch: f }).send(message)).rejects.toMatchObject({ code: "UNEXPECTED_RESPONSE" });
    const g = fakeFetch(() => new Response("not json", { status: 200 }));
    await expect(createPlunkSender(config, { fetch: g }).send(message)).rejects.toMatchObject({ code: "UNEXPECTED_RESPONSE" });
  });

  it("a throttled send counts as not sent", async () => {
    const f = fakeFetch(() => json(200, { success: true, data: { emails: [{ status: "throttled", email: null }] } }));
    await expect(createPlunkSender(config, { fetch: f }).send(message)).rejects.toMatchObject({ code: "THROTTLED" });
  });
});

describe("readEmailConfig", () => {
  it("both unset: email is off", () => {
    expect(readEmailConfig({})).toBeUndefined();
    expect(readEmailConfig({ PLUNK_SECRET_KEY: "", EMAIL_FROM: "  " })).toBeUndefined();
    expect(emailTransportFor({})).toBeUndefined();
  });

  it("both set and valid: Plunk", () => {
    expect(readEmailConfig({ PLUNK_SECRET_KEY: ` ${key} `, EMAIL_FROM: "hello@mail.example.test" })).toEqual(config);
    expect(emailTransportFor({ PLUNK_SECRET_KEY: key, EMAIL_FROM: "hello@mail.example.test" })).toBeDefined();
  });

  it.each([
    [{ PLUNK_SECRET_KEY: key }, "EMAIL_FROM", "missing"],
    [{ EMAIL_FROM: "hello@mail.example.test" }, "PLUNK_SECRET_KEY", "missing"],
    [{ PLUNK_SECRET_KEY: "pk_plunk_publickey000000", EMAIL_FROM: "hello@mail.example.test" }, "PLUNK_SECRET_KEY", "invalid"],
    [{ PLUNK_SECRET_KEY: key, EMAIL_FROM: "Storybook Studio" }, "EMAIL_FROM", "invalid"],
    [{ PLUNK_SECRET_KEY: 42, EMAIL_FROM: "hello@mail.example.test" }, "PLUNK_SECRET_KEY", "invalid"],
  ])("half set or invalid throws EmailConfigError (%j)", (settings, setting, problem) => {
    const error = (() => {
      try {
        readEmailConfig(settings);
      } catch (e) {
        return e;
      }
      return undefined;
    })();
    expect(error).toBeInstanceOf(EmailConfigError);
    expect(error).toMatchObject({ setting, problem });
    // The error names the setting, never its value.
    expect(String((error as Error).message)).not.toContain("pk_plunk");
  });
});
