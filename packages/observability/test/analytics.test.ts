import { describe, expect, it } from "vitest";
import type { ConsentPurpose } from "@storybook-studio/policy";
import { productEventNames, recordProductEvent, toDataPoint, type AnalyticsContext, type Logger } from "../src";

function setup(consents: ConsentPurpose[], dataset: "ok" | "none" | "throws" = "ok") {
  const points: unknown[] = [];
  const logs: { level: string; event: string; fields: unknown }[] = [];
  const log: Logger = { log: (level, event, fields) => logs.push({ level, event, fields }) };
  const ctx: AnalyticsContext = {
    dataset:
      dataset === "none"
        ? undefined
        : {
            writeDataPoint(point) {
              if (dataset === "throws") throw new TypeError("binding broke");
              points.push(point);
            },
          },
    appEnv: "staging",
    consents: new Set(consents),
    log,
  };
  return { ctx, points, logs };
}

describe("recordProductEvent", () => {
  it("writes the event with closed-set dimensions only", () => {
    const { ctx, points } = setup(["vpc", "analytics"]);
    expect(recordProductEvent(ctx, { name: "book.completed", bookMode: "co", contributors: "two_plus" })).toBe("recorded");
    expect(points).toEqual([{ indexes: ["book.completed"], blobs: ["book.completed", "staging", "co", "two_plus"], doubles: [1, 0, 0] }]);
  });

  it("records print orders with copies and total for conversion and order value", () => {
    expect(toDataPoint({ name: "print_order.placed", copies: 2, totalCents: 4998 }, "production")).toEqual({
      indexes: ["print_order.placed"],
      blobs: ["print_order.placed", "production", "", ""],
      doubles: [1, 2, 4998],
    });
  });

  it("writes nothing without the family's analytics consent", () => {
    const { ctx, points } = setup(["vpc"]);
    expect(recordProductEvent(ctx, { name: "family.onboarded" })).toBe("no_consent");
    expect(points).toEqual([]);
  });

  it("rejects identifiers, free text and unknown events", () => {
    const { ctx, points, logs } = setup(["vpc", "analytics"]);
    expect(recordProductEvent(ctx, { name: "family.onboarded", familyId: "fam-a" })).toBe("invalid");
    expect(recordProductEvent(ctx, { name: "story_plan.completed", bookMode: "kid", title: "A synthetic title" })).toBe("invalid");
    expect(recordProductEvent(ctx, { name: "page.viewed" })).toBe("invalid");
    expect(points).toEqual([]);
    expect(JSON.stringify(logs)).not.toContain("fam-a");
  });

  it("never throws: a broken binding is logged by class name", () => {
    const { ctx, logs } = setup(["vpc", "analytics"], "throws");
    expect(recordProductEvent(ctx, { name: "family.onboarded" })).toBe("failed");
    expect(logs).toEqual([{ level: "warn", event: "analytics.write_failed", fields: { event: "family.onboarded", error: "TypeError" } }]);
  });

  it("is a no-op without a dataset (local runs)", () => {
    const { ctx } = setup(["vpc", "analytics"], "none");
    expect(recordProductEvent(ctx, { name: "family.onboarded" })).toBe("no_dataset");
  });

  it("covers the activation, book completion and print conversion metrics", () => {
    expect([...productEventNames].sort()).toEqual(["book.completed", "family.onboarded", "print_order.placed", "story_plan.completed"]);
  });
});
