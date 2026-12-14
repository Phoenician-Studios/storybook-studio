import type { ConsentPurpose } from "@storybook-studio/policy";
import { z } from "zod";
import { errorName } from "./scrub";
import type { Logger } from "./log";

// First-party product analytics (SS-35) on Workers Analytics Engine. Server
// side only: there is no analytics script, pixel or SDK in any page, and no
// third party receives anything (CLAUDE.md, product plan §7).
//
// What a data point holds, and what it never holds:
// - The event name, the environment and a few closed-set dimensions (book
//   mode, a contributor bucket, a copy count, an order total in cents).
// - No family, parent, child, book or order ID; no hashed or pseudonymous ID;
//   no IP, user agent, URL, free text or child content. Metrics are counts
//   and ratios of counts (product plan §9), not per-family funnels.
// - Only for families that granted the separate `analytics` consent. Without
//   it nothing is written. Consent is the resource family's, read by the
//   data-access layer like any other consent.

/** The closed list of product events. Adding one needs its metric in docs/observability.md. */
export const productEventSchema = z.discriminatedUnion("name", [
  // Activation denominator: a family finished sign-up and consent.
  z.strictObject({ name: z.literal("family.onboarded") }),
  // Activation: "% of new families who finish a story plan".
  z.strictObject({ name: z.literal("story_plan.completed"), bookMode: z.enum(["kid", "parent", "co"]) }),
  // Activation and engagement: "% who finish a book", co-authoring adoption.
  z.strictObject({
    name: z.literal("book.completed"),
    bookMode: z.enum(["kid", "parent", "co"]),
    contributors: z.enum(["one", "two_plus"]),
  }),
  // Conversion: "finished book → print order rate", average order value, extra copies.
  z.strictObject({
    name: z.literal("print_order.placed"),
    copies: z.number().int().min(1).max(100),
    totalCents: z.number().int().min(0).max(10_000_000),
  }),
]);

export type ProductEvent = z.infer<typeof productEventSchema>;
export type ProductEventName = ProductEvent["name"];

export const productEventNames = productEventSchema.options.map((o) => o.shape.name.value) as readonly ProductEventName[];

/** The Analytics Engine binding (Workers `AnalyticsEngineDataset`), typed structurally. */
export interface AnalyticsDataset {
  writeDataPoint(point: { readonly indexes?: readonly string[]; readonly blobs?: readonly string[]; readonly doubles?: readonly number[] }): void;
}

export interface AnalyticsContext {
  /** The ANALYTICS binding, or undefined where there is none (local runs, tests). */
  readonly dataset: AnalyticsDataset | undefined;
  /** APP_ENV: local, dev, staging or production. */
  readonly appEnv: string;
  /** The consents the event's family currently has granted. */
  readonly consents: ReadonlySet<ConsentPurpose>;
  readonly log: Logger;
}

export type RecordResult = "recorded" | "no_consent" | "no_dataset" | "invalid" | "failed";

/**
 * The data point layout. Columns keep one meaning per position so queries
 * stay simple (see docs/observability.md):
 *   index1  event name (the sampling key; not an identifier)
 *   blob1   event name   blob2 APP_ENV   blob3 book mode   blob4 contributors
 *   double1 count (1)    double2 copies  double3 order total in cents
 */
export function toDataPoint(event: ProductEvent, appEnv: string): { indexes: string[]; blobs: string[]; doubles: number[] } {
  const bookMode = "bookMode" in event ? event.bookMode : "";
  const contributors = "contributors" in event ? event.contributors : "";
  const copies = "copies" in event ? event.copies : 0;
  const totalCents = "totalCents" in event ? event.totalCents : 0;
  return {
    indexes: [event.name],
    blobs: [event.name, appEnv, bookMode, contributors],
    doubles: [1, copies, totalCents],
  };
}

/**
 * Record one product event. Never throws: analytics must not break a parent's
 * request. A failure is logged (warn) by class name only.
 */
export function recordProductEvent(ctx: AnalyticsContext, event: unknown): RecordResult {
  const parsed = productEventSchema.safeParse(event);
  if (!parsed.success) {
    ctx.log.log("warn", "analytics.invalid_event");
    return "invalid";
  }
  if (!ctx.consents.has("analytics")) return "no_consent";
  if (ctx.dataset === undefined) return "no_dataset";
  try {
    ctx.dataset.writeDataPoint(toDataPoint(parsed.data, ctx.appEnv));
    return "recorded";
  } catch (error) {
    ctx.log.log("warn", "analytics.write_failed", { event: parsed.data.name, error: errorName(error) });
    return "failed";
  }
}
