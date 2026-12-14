import { describe, expect, it } from "vitest";
import { aiJob, issuePaths, jobLogFields, printRenderJob, retentionJob, vendorSubmitJob } from "../src/messages";
import { enqueuedAt, ids, printRenderBody, retentionBody } from "./helpers";

describe("job message schemas", () => {
  it("accept a valid message for each queue", () => {
    expect(printRenderJob.safeParse(printRenderBody()).success).toBe(true);
    expect(vendorSubmitJob.safeParse({ v: 1, jobId: ids.job, enqueuedAt, kind: "vendor-submit.submit", printJobId: ids.printJob }).success).toBe(true);
    expect(aiJob.safeParse({ v: 1, jobId: ids.job, enqueuedAt, kind: "ai-jobs.run", aiRequestId: ids.aiRequest }).success).toBe(true);
    expect(retentionJob.safeParse(retentionBody()).success).toBe(true);
  });

  it("reject extra fields, so child content can't ride along", () => {
    const result = printRenderJob.safeParse({ ...printRenderBody(), storyText: "Once upon a time" });
    expect(result.success).toBe(false);
  });

  it("reject a message meant for another queue", () => {
    expect(retentionJob.safeParse(printRenderBody()).success).toBe(false);
  });

  it("reject non-UUID IDs, unknown versions and bad timestamps", () => {
    expect(printRenderJob.safeParse({ ...printRenderBody(), printJobId: "1; DROP TABLE" }).success).toBe(false);
    expect(printRenderJob.safeParse({ ...printRenderBody(), v: 2 }).success).toBe(false);
    expect(printRenderJob.safeParse({ ...printRenderBody(), enqueuedAt: "yesterday" }).success).toBe(false);
    expect(printRenderJob.safeParse("not an object").success).toBe(false);
  });

  it("report where validation failed without the values", () => {
    const result = printRenderJob.safeParse({ ...printRenderBody(), printJobId: "secret-looking-value" });
    expect(result.success).toBe(false);
    if (!result.success) {
      expect(issuePaths(result.error)).toBe("printJobId");
      expect(issuePaths(result.error)).not.toContain("secret-looking-value");
    }
  });

  it("log fields are the envelope's IDs", () => {
    const job = printRenderJob.parse(printRenderBody());
    expect(jobLogFields(job)).toEqual(printRenderBody());
  });
});
