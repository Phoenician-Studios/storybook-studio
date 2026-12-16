import { describe, expect, it } from "vitest";
import { flagsFor } from "../src/flags";
import type { Env } from "../src/runtime";

// The jobs Worker's flags (SS-169) come from the Flagship FLAGS binding and
// fail closed. The binding here is an in-memory fake; synthetic data only.

const secret = "synthetic-test-secret-that-is-long-enough-0123456789";
const quiet = { log: () => undefined };

function envWith(fields: Partial<Env>): Env {
  return { APP_ENV: "staging", ...fields } as Env;
}

function fakeFlags(answer: boolean) {
  const contexts: unknown[] = [];
  return {
    contexts,
    FLAGS: {
      getBooleanValue: async (_flag: string, _fallback: boolean, context: unknown) => {
        contexts.push(context);
        return answer;
      },
    },
  };
}

describe("flagsFor", () => {
  it("is off without a FLAGS binding", async () => {
    const flags = await flagsFor(envWith({ FLAG_CONTEXT_SECRET: secret }), quiet);
    expect(await flags.isEnabled("ai-helpers", "fam-a")).toBe(false);
  });

  it("is off without the secret, and never asks Flagship", async () => {
    const fake = fakeFlags(true);
    const flags = await flagsFor(envWith({ FLAGS: fake.FLAGS }), quiet);
    expect(await flags.isEnabled("ai-helpers", "fam-a")).toBe(false);
    expect(fake.contexts).toHaveLength(0);
  });

  it("evaluates through the binding with only the opaque family key and the environment", async () => {
    const fake = fakeFlags(true);
    const flags = await flagsFor(envWith({ FLAGS: fake.FLAGS, FLAG_CONTEXT_SECRET: secret }), quiet);
    expect(await flags.isEnabled("ai-helpers", "fam-a")).toBe(true);
    expect(fake.contexts).toHaveLength(1);
    const context = fake.contexts[0] as Record<string, unknown>;
    expect(Object.keys(context).sort()).toEqual(["environment", "targetingKey"]);
    expect(context.environment).toBe("staging");
    expect(String(context.targetingKey)).not.toContain("fam-a");
  });

  it("is off for an unknown APP_ENV", async () => {
    const fake = fakeFlags(true);
    const flags = await flagsFor(envWith({ APP_ENV: "qa", FLAGS: fake.FLAGS, FLAG_CONTEXT_SECRET: secret }), quiet);
    expect(await flags.isEnabled("ai-helpers", "fam-a")).toBe(false);
  });
});
