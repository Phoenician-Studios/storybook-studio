import { z } from "zod";
import type { QueueName } from "./queues";

// Queue message schemas (SS-33). Every message is validated with zod before a
// handler sees it (CLAUDE.md: validate queue messages at the boundary).
//
// Messages carry IDs only, never child content (story text, drawings, names,
// PINs) or personal information. The schemas are strict, so an extra field is
// rejected rather than carried along. Handlers load what they need through
// @storybook-studio/db/access, which checks the policy layer, and re-check
// consent and the child's AI level when the job runs, not only when it was
// enqueued.

const envelope = {
  /** Message format version. Bump it (and keep reading the old one) on change. */
  v: z.literal(1),
  /** Unique per job, for idempotency and for tracing a job through the logs. */
  jobId: z.uuid(),
  enqueuedAt: z.iso.datetime(),
};

export const printRenderJob = z.strictObject({
  ...envelope,
  kind: z.literal("print-render.render"),
  /** print_job row whose PDF should be rendered. */
  printJobId: z.uuid(),
});

/**
 * Render the parent's screen PDF of an approved book (SS-104), on the
 * print-render queue: it needs the same browser, and shares its limits.
 */
export const bookPdfJob = z.strictObject({
  ...envelope,
  kind: z.literal("print-render.book-pdf"),
  /** book_pdf row to render. */
  bookPdfId: z.uuid(),
});

/** Everything the print-render queue carries. */
export const printRenderQueueJob = z.discriminatedUnion("kind", [printRenderJob, bookPdfJob]);

export const vendorSubmitJob = z.strictObject({
  ...envelope,
  kind: z.literal("vendor-submit.submit"),
  /** print_job row whose rendered PDF should be sent to the POD vendor. */
  printJobId: z.uuid(),
});

export const aiJob = z.strictObject({
  ...envelope,
  kind: z.literal("ai-jobs.run"),
  /**
   * The AI request this job runs. The AI ticket that first uses this queue
   * defines the record; it starts from the child's own input (CLAUDE.md).
   */
  aiRequestId: z.uuid(),
});

export const retentionJob = z.strictObject({
  ...envelope,
  kind: z.literal("retention.sweep"),
  /** The cron run that enqueued the sweep. */
  scheduledTime: z.iso.datetime(),
});

export const jobSchemas = {
  "print-render": printRenderQueueJob,
  "vendor-submit": vendorSubmitJob,
  "ai-jobs": aiJob,
  retention: retentionJob,
} as const satisfies Record<QueueName, z.ZodType>;

export type PrintRenderJob = z.infer<typeof printRenderJob>;
export type BookPdfJob = z.infer<typeof bookPdfJob>;
export type VendorSubmitJob = z.infer<typeof vendorSubmitJob>;
export type AiJob = z.infer<typeof aiJob>;
export type RetentionJob = z.infer<typeof retentionJob>;
export type JobFor<Q extends QueueName> = z.infer<(typeof jobSchemas)[Q]>;

/** The IDs of a valid job, safe to log (the schemas allow nothing else). */
export function jobLogFields(job: JobFor<QueueName>): Readonly<Record<string, string | number>> {
  const fields: Record<string, string | number> = {};
  for (const [key, value] of Object.entries(job) as [string, unknown][]) {
    if (typeof value === "string" || typeof value === "number") fields[key] = value;
  }
  return fields;
}

/** Where validation failed, without the values (they may be anything). */
export function issuePaths(error: z.ZodError): string {
  return error.issues.map((issue) => (issue.path.length > 0 ? issue.path.join(".") : "(root)")).join(",");
}
