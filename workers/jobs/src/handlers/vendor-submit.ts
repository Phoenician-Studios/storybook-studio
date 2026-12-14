import type { JobHandler } from "../consumer";
import { JobNotImplementedError } from "../errors";

// POD vendor order submission. Skeleton from SS-33; the fulfilment ticket
// implements it. Send the vendor only the print PDF and the parent's address
// (Legal Workplan 2.2). Until then a message here retries and lands in the
// DLQ, which alerts.

export const handleVendorSubmit: JobHandler<"vendor-submit"> = async (job) => {
  throw new JobNotImplementedError(job.kind);
};
