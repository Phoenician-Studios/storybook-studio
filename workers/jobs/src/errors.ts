// Typed errors thrown by job handlers. The consumer logs only the class name
// (log.ts), so a message may describe the problem but must not contain child
// content or personal information.

export class JobError extends Error {
  override name = "JobError";
}

/** The handler for this job type isn't built yet (skeleton from SS-33). */
export class JobNotImplementedError extends JobError {
  override name = "JobNotImplementedError";
  constructor(kind: string) {
    super(`No handler implemented yet for ${kind}`);
  }
}
