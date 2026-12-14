// Why a download ZIP (SS-166) wasn't made. Safe to show the parent as a
// plain message; neither says anything about the children's data.

/** The drawings and recordings pass the ZIP's limits. Nothing was stored. */
export class ArchiveTooLargeError extends Error {
  override readonly name = "ArchiveTooLargeError";
  constructor() {
    super("Too much to put in one download");
  }
}

/** The family made `maxArchivesPerDay` ZIPs in the last 24 hours. */
export class ArchiveRateLimitedError extends Error {
  override readonly name = "ArchiveRateLimitedError";
  constructor() {
    super("Too many downloads today");
  }
}
