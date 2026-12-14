import { describe, expect, it } from "vitest";
import { deadLetterQueueName, maxRetryDelaySeconds, parseQueueName, queueName, queueNames, queueSettings, retryDelay } from "../src/queues";

describe("queue names", () => {
  it("follow storybook-studio-<env>-<name>[-dlq]", () => {
    expect(queueName("staging", "print-render")).toBe("storybook-studio-staging-print-render");
    expect(deadLetterQueueName("production", "retention")).toBe("storybook-studio-production-retention-dlq");
  });

  it("parse back to the job queue and whether it is the DLQ", () => {
    for (const env of ["local", "dev", "staging", "production"] as const) {
      for (const name of queueNames) {
        expect(parseQueueName(queueName(env, name))).toEqual({ name, deadLetter: false });
        expect(parseQueueName(deadLetterQueueName(env, name))).toEqual({ name, deadLetter: true });
      }
    }
  });

  it("don't match the old shared jobs queue or other names", () => {
    expect(parseQueueName("storybook-studio-dev-jobs")).toBeNull();
    expect(parseQueueName("storybook-studio-qa-print-render")).toBeNull();
    expect(parseQueueName("print-render")).toBeNull();
  });
});

describe("retry delay", () => {
  it("doubles from the base delay per attempt", () => {
    const settings = queueSettings["print-render"];
    expect(retryDelay(settings, 1)).toBe(60);
    expect(retryDelay(settings, 2)).toBe(120);
    expect(retryDelay(settings, 3)).toBe(240);
  });

  it("is capped at the Queues maximum", () => {
    expect(retryDelay(queueSettings["vendor-submit"], 20)).toBe(maxRetryDelaySeconds);
  });

  it("every queue retries at least once and dead-letters after", () => {
    for (const name of queueNames) {
      expect(queueSettings[name].maxRetries).toBeGreaterThanOrEqual(1);
      expect(queueSettings[name].retryDelaySeconds).toBeLessThanOrEqual(maxRetryDelaySeconds);
    }
  });
});
