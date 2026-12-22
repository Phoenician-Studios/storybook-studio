import type { Logger } from "@storybook-studio/observability";
import { describe, expect, it } from "vitest";
import {
  allFlagsOff,
  createFamilyKeyer,
  createFlagEvaluator,
  createFlagEvaluatorFromEnv,
  createInMemoryFlagProvider,
  flagDefinitions,
  flagKeys,
  safeFlagValue,
  type FlagKey,
  type FlagProvider,
} from "../src";

// Flags fail closed (SS-36). Synthetic IDs and secrets only.

const secret = "synthetic-test-secret-that-is-long-enough-0123456789";
const famA = "fam-a";
const famB = "fam-b";

function recordingLogger() {
  const lines: { level: string; event: string; fields: Readonly<Record<string, unknown>> }[] = [];
  const logger: Logger = { log: (level, event, fields = {}) => void lines.push({ level, event, fields }) };
  return { logger, lines };
}

async function evaluator(provider: FlagProvider | null, opts: { timeoutMs?: number; logger?: Logger } = {}) {
  return createFlagEvaluator({ provider, familyKeyer: await createFamilyKeyer(secret), environment: "staging", ...opts });
}

describe("the flag registry", () => {
  it("is all booleans with off as the safe value", () => {
    expect(safeFlagValue).toBe(false);
    expect(flagKeys.length).toBeGreaterThan(0);
    for (const key of flagKeys) expect(key).toMatch(/^[a-z0-9]+(?:-[a-z0-9]+)*$/);
  });

  it("has the global AI kill switch and one flag per AI helper", () => {
    expect(flagDefinitions["ai-helpers"].purpose).toBe("killSwitch");
    expect(flagKeys).toEqual(expect.arrayContaining(["ai-story-coach", "ai-word-helper", "ai-read-aloud", "ai-magic-polish", "ai-parent-writing-help"]));
  });

  it("has the paper-drawing-upload flag (SS-74), a rollout that is off unless turned on", () => {
    expect(flagDefinitions["paper-drawing-upload"].purpose).toBe("rollout");
    expect(flagKeys).toContain("paper-drawing-upload");
  });

  it("has the family-share-links flag (SS-103), a rollout that is off unless turned on", () => {
    expect(flagDefinitions["family-share-links"].purpose).toBe("rollout");
    expect(flagKeys).toContain("family-share-links");
  });

  it("has the voice-to-text flag (SS-72), a rollout that is off unless turned on", () => {
    expect(flagDefinitions["voice-to-text"].purpose).toBe("rollout");
    expect(flagKeys).toContain("voice-to-text");
  });

  it("has the image-moderation flag (SS-107), off being the safe value like every flag", () => {
    expect(flagDefinitions["image-moderation"].purpose).toBe("rollout");
    expect(flagKeys).toContain("image-moderation");
  });
});

describe("the family context", () => {
  it("is an opaque, stable key: never the family ID", async () => {
    const keyer = await createFamilyKeyer(secret);
    const a = await keyer(famA);
    expect(a).toBe(await keyer(famA));
    expect(a).not.toBe(await keyer(famB));
    expect(a).not.toContain(famA);
    expect(a).toMatch(/^[A-Za-z0-9_-]{43}$/);
  });

  it("depends on the secret", async () => {
    const other = await createFamilyKeyer(`${secret}-other`);
    expect(await other(famA)).not.toBe(await (await createFamilyKeyer(secret))(famA));
  });

  it("refuses a short secret", async () => {
    await expect(createFamilyKeyer("too-short")).rejects.toThrow();
  });

  it("sends the provider only kind, opaque key and environment", async () => {
    const provider = createInMemoryFlagProvider({ "ai-helpers": true });
    await (await evaluator(provider)).isEnabled("ai-helpers", famA);
    expect(provider.seen).toHaveLength(1);
    const { context } = provider.seen[0]!;
    expect(Object.keys(context).sort()).toEqual(["environment", "key", "kind"]);
    expect(context.kind).toBe("family");
    expect(context.environment).toBe("staging");
    expect(JSON.stringify(context)).not.toContain(famA);
  });
});

describe("evaluation", () => {
  it("is on only when the provider says true", async () => {
    const provider = createInMemoryFlagProvider({ "ai-helpers": true, "ai-story-coach": false });
    const flags = await evaluator(provider);
    expect(await flags.isEnabled("ai-helpers", famA)).toBe(true);
    expect(await flags.isEnabled("ai-story-coach", famA)).toBe(false);
    expect(await flags.isEnabled("ai-magic-polish", famA)).toBe(false); // not set
  });

  it("rolls out by family cohort and by environment", async () => {
    const keyer = await createFamilyKeyer(secret);
    const provider = createInMemoryFlagProvider({ "ai-story-coach": { on: true, families: [await keyer(famA)], environments: ["staging"] } });
    const staging = await evaluator(provider);
    expect(await staging.isEnabled("ai-story-coach", famA)).toBe(true);
    expect(await staging.isEnabled("ai-story-coach", famB)).toBe(false);
    const production = createFlagEvaluator({ provider, familyKeyer: keyer, environment: "production" });
    expect(await production.isEnabled("ai-story-coach", famA)).toBe(false);
  });

  it("is off with no provider or no keyer", async () => {
    const provider = createInMemoryFlagProvider({ "ai-helpers": true });
    expect(await (await evaluator(null)).isEnabled("ai-helpers", famA)).toBe(false);
    expect(await createFlagEvaluator({ provider, familyKeyer: null, environment: "dev" }).isEnabled("ai-helpers", famA)).toBe(false);
    expect(await allFlagsOff.isEnabled("ai-helpers", famA)).toBe(false);
  });

  it("is off when the provider throws, and logs no IDs", async () => {
    const { logger, lines } = recordingLogger();
    const broken: FlagProvider = { boolVariation: async () => { throw new TypeError("boom"); } };
    expect(await (await evaluator(broken, { logger })).isEnabled("ai-helpers", famA)).toBe(false);
    expect(lines).toEqual([{ level: "warn", event: "flag.evaluation_failed", fields: { flag: "ai-helpers", error: "TypeError" } }]);
  });

  it("is off when the provider times out", async () => {
    const hanging: FlagProvider = { boolVariation: () => new Promise<boolean>(() => {}) };
    expect(await (await evaluator(hanging, { timeoutMs: 20 })).isEnabled("ai-helpers", famA)).toBe(false);
  });

  it("is off when the provider answers anything but true", async () => {
    const weird: FlagProvider = { boolVariation: async () => "true" as unknown as boolean };
    expect(await (await evaluator(weird)).isEnabled("ai-helpers", famA)).toBe(false);
  });

  it("is off for an unknown flag or a bad family ID", async () => {
    const provider = createInMemoryFlagProvider({ "ai-helpers": true });
    const flags = await evaluator(provider);
    expect(await flags.isEnabled("not-a-flag" as FlagKey, famA)).toBe(false);
    expect(await flags.isEnabled("ai-helpers", "")).toBe(false);
    expect(await flags.isEnabled("ai-helpers", "x".repeat(65))).toBe(false);
  });
});

describe("createFlagEvaluatorFromEnv", () => {
  const provider = createInMemoryFlagProvider({ "ai-helpers": true });

  it("works with APP_ENV, the secret and a provider", async () => {
    const flags = await createFlagEvaluatorFromEnv({ APP_ENV: "dev", FLAG_CONTEXT_SECRET: secret }, provider);
    expect(await flags.isEnabled("ai-helpers", famA)).toBe(true);
  });

  it("turns every flag off when anything is missing", async () => {
    const { logger } = recordingLogger();
    for (const env of [{}, { APP_ENV: "dev" }, { FLAG_CONTEXT_SECRET: secret }, { APP_ENV: "moon", FLAG_CONTEXT_SECRET: secret }, { APP_ENV: "dev", FLAG_CONTEXT_SECRET: "short" }]) {
      expect(await (await createFlagEvaluatorFromEnv(env, provider, logger)).isEnabled("ai-helpers", famA)).toBe(false);
    }
    expect(await (await createFlagEvaluatorFromEnv({ APP_ENV: "dev", FLAG_CONTEXT_SECRET: secret }, null, logger)).isEnabled("ai-helpers", famA)).toBe(false);
  });
});
