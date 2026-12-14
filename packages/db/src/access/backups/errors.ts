// Typed backup errors (SS-35). Their names go in logs (`errorName`); their
// messages hold no IDs, URLs or tokens.

/** The export API token or account ID isn't set for this environment. */
export class BackupNotConfiguredError extends Error {
  override readonly name = "BackupNotConfiguredError";
  constructor() {
    super("Database backup is not configured");
  }
}

/** The D1 export API refused or failed the export. */
export class BackupExportError extends Error {
  override readonly name = "BackupExportError";
  constructor(readonly stage: "start" | "poll" | "status" | "timeout" | "download" | "store") {
    super(`Database export failed at ${stage}`);
  }
}
