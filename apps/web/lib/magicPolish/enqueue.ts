import { abandonMagicPolishRequest, type AccessContext, type MagicPolishRequestView } from "@storybook-studio/db/access";
import { aiJob } from "@storybook-studio/jobs/messages";
import { getBindings } from "@/lib/bindings";
import { errorName, serverLog } from "@/lib/log";

/**
 * Server-only: put a recorded AI picture request (Magic Polish, SS-83, or a
 * page picture, SS-237) on the ai-jobs queue, its ID only. If it can't be
 * queued nothing will run it, so it is given up and the page can be asked
 * again. Returns whether it was queued.
 */
export async function enqueueImageRequest(access: AccessContext, { requestId, pageId }: Pick<MagicPolishRequestView, "requestId" | "pageId">): Promise<boolean> {
  try {
    const { aiJobsQueue } = await getBindings();
    if (aiJobsQueue === undefined) throw new Error("AI_JOBS_QUEUE is not bound");
    await aiJobsQueue.send(aiJob.parse({ v: 1, jobId: crypto.randomUUID(), enqueuedAt: new Date().toISOString(), kind: "ai-jobs.run", aiRequestId: requestId }));
    return true;
  } catch (error) {
    serverLog.log("error", "magic_polish.enqueue_failed", { error: errorName(error) });
    await abandonMagicPolishRequest(access, { pageId, requestId }).catch(() => undefined);
    return false;
  }
}
