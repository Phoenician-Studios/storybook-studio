import type { SystemActor } from "@storybook-studio/policy";
import {
  createDatabase,
  purgeDeletedMedia,
  purgeExpiredAiQuota,
  purgeWithdrawnChildData,
  sendWithdrawalReminders,
  type D1Client,
  type EmailSender,
} from "@storybook-studio/db/access";
import type { JobContext, JobHandler } from "../consumer";
import { emailSenderFor } from "../email";
import type { Env } from "../runtime";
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

export class ReminderSendFailedError extends Error {
  override name = "ReminderSendFailedError";
}

/** The retention job as the policy sees it. Built here, never from a message. */
export const retentionActor: SystemActor = { kind: "system", job: "retention" };

function accessFor(ctx: JobContext) {
  // The binding is the Workers D1Database; runtime.ts types it opaquely.
  return { db: createDatabase(ctx.env.DB as D1Client), actor: retentionActor };
}

/**
 * Delete all the child data of families whose consent withdrawal is 30 days
 * old (SS-66), unless they gave consent again or are on legal hold. A held
 * family is logged (warn, counts only) and checked again the next night.
 */
export const withdrawalDeletionRule: RetentionRule = {
  name: "withdrawal-deletions",
  async run(ctx) {
    const result = await purgeWithdrawnChildData(accessFor(ctx), { bucket: ctx.env.MEDIA });
    if (result.held > 0) ctx.log.log("warn", "retention.withdrawal.held", { families: result.held });
    if (result.filesPending > 0) ctx.log.log("warn", "retention.withdrawal.files_pending", { files: result.filesPending });
    return { deleted: result.children };
  },
};

/**
 * The day-1 and day-23 reminders and the "deletion done" email (SS-66).
 * Fails safe without an email sender: nothing sent, a warning logged, the
 * deletion unaffected. A send that throws fails the rule, so it alerts and
 * the next attempt retries it.
 */
export function createWithdrawalReminderRule(senderFor: (env: Env) => EmailSender | undefined = emailSenderFor): RetentionRule {
  return {
    name: "withdrawal-reminders",
    async run(ctx) {
      const result = await sendWithdrawalReminders(accessFor(ctx), senderFor(ctx.env));
      if (result.skipped > 0) ctx.log.log("warn", "retention.reminder.skipped", { emails: result.skipped, reason: "email_not_configured" });
      if (result.failed > 0) throw new ReminderSendFailedError(`${result.failed} reminder email(s) failed`);
      return { deleted: 0 };
    },
  };
}

/**
 * Delete the R2 objects of rows already deleted (SS-66): what a parent's
 * deletion couldn't remove from R2 at once. Fails on any R2 or D1 error, so
 * the sweep retries and alerts.
 */
export const deletedMediaRule: RetentionRule = {
  name: "deleted-media",
  async run(ctx) {
    return { deleted: await purgeDeletedMedia(accessFor(ctx), ctx.env.MEDIA) };
  },
};

/**
 * Delete every AI rate-limit window that has ended (SS-34): IDs and counts
 * only, useless once their minute is over. Fails on a D1 error, so it alerts.
 */
export const aiQuotaWindowsRule: RetentionRule = {
  name: "ai-quota-windows",
  async run(ctx) {
    return { deleted: await purgeExpiredAiQuota(accessFor(ctx)) };
  },
};

/**
 * The rules the sweep runs, in order: the withdrawal deletions first, so the
 * "done" email goes out the same night, and the media purge last, to catch
 * any object an earlier rule couldn't delete. The AI rate-limit windows
 * (SS-34) don't depend on the others. SS-115 adds the rest.
 */
export const retentionRules: readonly RetentionRule[] = [withdrawalDeletionRule, createWithdrawalReminderRule(), deletedMediaRule, aiQuotaWindowsRule];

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
