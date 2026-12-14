import type { JobContext, JobHandler } from "../consumer";
import { errorName } from "../log";

// The nightly retention sweep (SS-33 skeleton). The cron (retention-cron.ts)
// enqueues one `retention.sweep` message a night; this handler runs every
// registered rule. SS-115 adds the rules (abandoned drafts, raw uploads,
// narration with the book, AI logs) with their tests. Each rule must go
// through @storybook-studio/db/access, never D1 directly.
//
// A failing rule fails the sweep, so the message retries and, after the last
// retry, lands in the DLQ and alerts: deletion is never skipped silently.

export interface RetentionRuleResult {
  /** Records or objects deleted in this run. */
  readonly deleted: number;
}

export interface RetentionRule {
  /** Stable name for logs and monitoring, for example "abandoned-drafts". */
  readonly name: string;
  run(ctx: JobContext): Promise<RetentionRuleResult>;
}

export class RetentionRuleFailedError extends Error {
  override name = "RetentionRuleFailedError";
}

/** The rules the sweep runs, in order. Empty until SS-115. */
export const retentionRules: readonly RetentionRule[] = [];

export function createRetentionHandler(rules: readonly RetentionRule[]): JobHandler<"retention"> {
  return async (job, ctx) => {
    const failed: string[] = [];
    let deleted = 0;
    for (const rule of rules) {
      try {
        const result = await rule.run(ctx);
        deleted += result.deleted;
        ctx.log.log("info", "retention.rule.completed", { jobId: job.jobId, rule: rule.name, deleted: result.deleted });
      } catch (error) {
        failed.push(rule.name);
        ctx.log.log("error", "retention.rule.failed", { jobId: job.jobId, rule: rule.name, error: errorName(error), alert: true });
      }
    }
    ctx.log.log("info", "retention.sweep.completed", { jobId: job.jobId, scheduledTime: job.scheduledTime, rules: rules.length, failed: failed.length, deleted });
    if (failed.length > 0) throw new RetentionRuleFailedError(`${failed.length} retention rule(s) failed`);
  };
}

export const handleRetention: JobHandler<"retention"> = createRetentionHandler(retentionRules);
