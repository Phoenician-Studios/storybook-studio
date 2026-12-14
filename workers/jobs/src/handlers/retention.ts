import type { SystemActor } from "@storybook-studio/policy";
import { createDatabase, purgeDeletedMedia, type D1Client } from "@storybook-studio/db/access";
import type { JobContext, JobHandler } from "../consumer";
import { errorName } from "../log";

// The nightly retention sweep (SS-33). The cron (retention-cron.ts) enqueues
// one `retention.sweep` message a night; this handler runs every registered
// rule. Each rule goes through @storybook-studio/db/access as the retention
// system actor, which the policy confines to its retention actions
// (`systemJobActions.retention`), never D1 directly. SS-66 adds the first
// rule (the media deletion queue); SS-115 adds the rest (abandoned drafts,
// raw uploads, narration with the book, AI logs) with their tests.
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

/** The retention job as the policy sees it. Built here, never from a message. */
export const retentionActor: SystemActor = { kind: "system", job: "retention" };

/**
 * Delete the R2 objects of rows already deleted (SS-66): what a parent's
 * deletion couldn't remove from R2 at once. Fails on any R2 or D1 error, so
 * the sweep retries and alerts.
 */
export const deletedMediaRule: RetentionRule = {
  name: "deleted-media",
  async run(ctx) {
    // The binding is the Workers D1Database; runtime.ts types it opaquely.
    const access = { db: createDatabase(ctx.env.DB as D1Client), actor: retentionActor };
    return { deleted: await purgeDeletedMedia(access, ctx.env.MEDIA) };
  },
};

/** The rules the sweep runs, in order. SS-115 adds the rest. */
export const retentionRules: readonly RetentionRule[] = [deletedMediaRule];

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
