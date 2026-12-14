import type { JobHandler } from "../consumer";
import { JobNotImplementedError } from "../errors";

// Print rendering (Browser Rendering → 300 DPI PDF with bleed, preflight with
// pdf-lib). Skeleton from SS-33; the print ticket implements it. Until then a
// message here retries and lands in the DLQ, which alerts.

export const handlePrintRender: JobHandler<"print-render"> = async (job) => {
  throw new JobNotImplementedError(job.kind);
};
