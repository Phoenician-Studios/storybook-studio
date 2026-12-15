import { afterEach, describe, expect, it, vi } from "vitest";
import { emailSenderFor } from "./email";

// Which account-email sender each environment gets (SS-60, SS-170). No
// request is ever sent: these only check the selection. Synthetic values.

const key = "sk_plunk_synthetictestkey0000";

afterEach(() => vi.restoreAllMocks());

describe("emailSenderFor", () => {
  it("local: the development outbox, whatever the secrets", () => {
    expect(emailSenderFor({ APP_ENV: "local" })).toBeDefined();
    expect(emailSenderFor({})).toBeDefined();
  });

  it.each(["dev", "staging", "production"])("%s without the Plunk secrets: no sender, so sign-up fails closed", (env) => {
    expect(emailSenderFor({ APP_ENV: env })).toBeUndefined();
  });

  it.each(["dev", "staging", "production"])("%s with PLUNK_SECRET_KEY and EMAIL_FROM: a Plunk sender", (env) => {
    expect(emailSenderFor({ APP_ENV: env, PLUNK_SECRET_KEY: key, EMAIL_FROM: "hello@mail.example.test" })).toBeDefined();
  });

  it("half set: no sender, and an error log that alerts and names no value", () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
    expect(emailSenderFor({ APP_ENV: "staging", PLUNK_SECRET_KEY: key })).toBeUndefined();
    const logged = error.mock.calls.flat().map(String).join(" ");
    expect(logged).toContain("email.not_configured");
    expect(logged).not.toContain(key);
  });
});
