import { describe, expect, it } from "vitest";
import {
  createFamilyKeyer,
  createFlagEvaluator,
  createFlagEvaluatorFromEnv,
  createFlagshipProvider,
  flagshipProviderFromEnv,
  isFlagshipBinding,
  type FlagKey,
  type FlagshipBinding,
  type FlagshipContext,
} from "../src";

// The Cloudflare Flagship adapter (SS-169), against an in-memory binding: no
// real Flagship calls. Synthetic IDs and secrets only.

const secret = "synthetic-test-secret-that-is-long-enough-0123456789";
const famA = "fam-a";
const famB = "fam-b";

/** An in-memory stand-in for the Workers `Flagship` binding. */
function fakeBinding(answer: (flag: string, context: FlagshipContext | undefined) => unknown) {
  const calls: { flag: string; defaultValue: boolean; context: FlagshipContext | undefined }[] = [];
  const binding: FlagshipBinding = {
    async getBooleanValue(flag, defaultValue, context) {
      calls.push({ flag, defaultValue, context });
      return answer(flag, context) as boolean;
    },
  };
  return { binding, calls };
}

async function evaluatorOver(binding: FlagshipBinding, timeoutMs?: number) {
  return createFlagEvaluator({
    provider: createFlagshipProvider(binding),
    familyKeyer: await createFamilyKeyer(secret),
    environment: "staging",
    timeoutMs,
    logger: { log: () => undefined },
  });
}

describe("the Flagship provider", () => {
  it("sends only the opaque family key (as targetingKey) and the environment", async () => {
    const { binding, calls } = fakeBinding(() => true);
    const flags = await evaluatorOver(binding);
    expect(await flags.isEnabled("ai-helpers", famA)).toBe(true);

    expect(calls).toHaveLength(1);
    const call = calls[0];
    expect(call?.flag).toBe("ai-helpers");
    expect(call?.defaultValue).toBe(false);
    expect(Object.keys(call?.context ?? {}).sort()).toEqual(["environment", "targetingKey"]);
    expect(call?.context?.environment).toBe("staging");
    const key = call?.context?.targetingKey ?? "";
    expect(key).toBe(await (await createFamilyKeyer(secret))(famA));
    expect(key).not.toContain(famA);
    expect(key).toMatch(/^[A-Za-z0-9_-]{43}$/);
  });

  it("gives each family its own stable key, so rollouts bucket by family", async () => {
    const { binding, calls } = fakeBinding(() => false);
    const flags = await evaluatorOver(binding);
    await flags.isEnabled("ai-story-coach", famA);
    await flags.isEnabled("ai-story-coach", famB);
    await flags.isEnabled("ai-story-coach", famA);
    const keys = calls.map((c) => c.context?.targetingKey);
    expect(keys[0]).toBe(keys[2]);
    expect(keys[0]).not.toBe(keys[1]);
  });

  it("serves a cohort: on for the targeted family key only", async () => {
    const keyer = await createFamilyKeyer(secret);
    const cohort = new Set([await keyer(famA)]);
    const { binding } = fakeBinding((_flag, context) => cohort.has(context?.targetingKey ?? ""));
    const flags = await evaluatorOver(binding);
    expect(await flags.isEnabled("ai-word-helper", famA)).toBe(true);
    expect(await flags.isEnabled("ai-word-helper", famB)).toBe(false);
  });

  it.each([
    ["false", () => false],
    ["a string", () => "true"],
    ["a number", () => 1],
    ["undefined", () => undefined],
  ])("is off when the binding answers %s", async (_label, answer) => {
    const { binding } = fakeBinding(answer);
    expect(await (await evaluatorOver(binding)).isEnabled("ai-read-aloud", famA)).toBe(false);
  });

  it("is off when the binding throws", async () => {
    const binding: FlagshipBinding = { getBooleanValue: async () => Promise.reject(new Error("synthetic")) };
    expect(await (await evaluatorOver(binding)).isEnabled("ai-magic-polish", famA)).toBe(false);
  });

  it("is off when the binding doesn't answer in time", async () => {
    const binding: FlagshipBinding = { getBooleanValue: () => new Promise<boolean>(() => undefined) };
    expect(await (await evaluatorOver(binding, 20)).isEnabled("ai-helpers", famA)).toBe(false);
  });

  it("never asks Flagship about an unknown flag", async () => {
    const { binding, calls } = fakeBinding(() => true);
    expect(await (await evaluatorOver(binding)).isEnabled("not-a-flag" as FlagKey, famA)).toBe(false);
    expect(calls).toHaveLength(0);
  });
});

describe("flagshipProviderFromEnv", () => {
  it("is null without a FLAGS binding, or with something that isn't one", () => {
    expect(flagshipProviderFromEnv({})).toBeNull();
    expect(flagshipProviderFromEnv({ FLAGS: "app-id" })).toBeNull();
    expect(flagshipProviderFromEnv({ FLAGS: { getBooleanValue: true } })).toBeNull();
    expect(isFlagshipBinding(null)).toBe(false);
  });

  it("builds one provider per binding (once per isolate)", () => {
    const { binding } = fakeBinding(() => true);
    const first = flagshipProviderFromEnv({ FLAGS: binding });
    expect(first).not.toBeNull();
    expect(flagshipProviderFromEnv({ FLAGS: binding })).toBe(first);
  });

  it("turns every flag off through createFlagEvaluatorFromEnv when the binding is missing", async () => {
    const flags = await createFlagEvaluatorFromEnv({ APP_ENV: "staging", FLAG_CONTEXT_SECRET: secret }, flagshipProviderFromEnv({}));
    expect(await flags.isEnabled("ai-helpers", famA)).toBe(false);
  });

  it("evaluates through the binding when APP_ENV, the secret and the binding are all set", async () => {
    const { binding, calls } = fakeBinding(() => true);
    const env = { APP_ENV: "production", FLAG_CONTEXT_SECRET: secret, FLAGS: binding };
    const flags = await createFlagEvaluatorFromEnv(env, flagshipProviderFromEnv(env), { log: () => undefined });
    expect(await flags.isEnabled("ai-helpers", famA)).toBe(true);
    expect(calls[0]?.context?.environment).toBe("production");
  });

  it("stays off with a binding but no secret", async () => {
    const { binding, calls } = fakeBinding(() => true);
    const env = { APP_ENV: "production", FLAGS: binding };
    const flags = await createFlagEvaluatorFromEnv(env, flagshipProviderFromEnv(env), { log: () => undefined });
    expect(await flags.isEnabled("ai-helpers", famA)).toBe(false);
    expect(calls).toHaveLength(0);
  });
});
