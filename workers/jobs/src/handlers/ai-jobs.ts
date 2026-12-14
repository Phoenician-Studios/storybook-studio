import type { JobHandler } from "../consumer";
import { JobNotImplementedError } from "../errors";

// Asynchronous AI work (for example Magic Polish). Skeleton from SS-33; the AI
// ticket that first uses it implements it through packages/ai, which checks
// consent and the child's AI level on the server when the job runs, routes
// through AI Gateway, moderates the output and logs AI use per book. Until
// then a message here retries and lands in the DLQ, which alerts.

export const handleAiJob: JobHandler<"ai-jobs"> = async (job) => {
  throw new JobNotImplementedError(job.kind);
};
