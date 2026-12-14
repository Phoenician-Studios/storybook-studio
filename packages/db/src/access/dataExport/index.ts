// The parent's download ZIP (SS-166): the JSON export with the children's
// drawings and recordings. See docs/privacy-dashboard.md.
export {
  createChildDataArchive,
  dataExportPathPrefix,
  dataExportTtlMs,
  maxArchiveBytes,
  maxArchiveFiles,
  maxArchivesPerDay,
  type ArchivedFile,
  type ChildDataArchive,
  type ChildDataArchiveIndex,
} from "./archive";
export { readDataExport, type DataExportDownload } from "./download";
export { ArchiveInterruptedError, ArchiveRateLimitedError, ArchiveTooLargeError } from "./errors";
export { purgeDataExports, type DataExportPurgeResult } from "./store";
