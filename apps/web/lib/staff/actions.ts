"use server";

import { AccessDeniedError, decideReviewItem, InvalidInputError, ReviewNotAllowedError } from "@storybook-studio/db/access";
import { recordReviewMetric } from "@storybook-studio/observability";
import { notFound, redirect } from "next/navigation";
import { z } from "zod";
import { getBindings } from "@/lib/bindings";
import { errorName, serverLog } from "@/lib/log";
import { currentStaff } from "./session";

// The review decision (SS-110). The staff actor comes from the verified
// staff session (currentStaff, SS-171), never from the form. The form names
// only the item, the decision and a reason code; the data-access layer
// checks the policy, validates them (zod, closed lists) and writes the change
// and its audit row in one batch. A resolution then records the
// time-to-resolve metric (Analytics Engine, no IDs).

const formSchema = z.strictObject({
  kind: z.enum(["flag", "book"]),
  id: z.string().min(1).max(64),
  decision: z.string().min(1).max(32),
  reasonCode: z.string().min(1).max(64),
  /** The field revision the reviewer read, for approving a text flag. */
  revision: z
    .string()
    .regex(/^\d{1,16}$/)
    .optional(),
});

function read(formData: FormData) {
  return formSchema.safeParse({
    kind: formData.get("kind"),
    id: formData.get("id"),
    decision: formData.get("decision"),
    reasonCode: formData.get("reasonCode"),
    revision: formData.get("revision") ?? undefined,
  });
}

/** Decide one queue item, then go back to it with the outcome. */
export async function decideReviewAction(formData: FormData): Promise<void> {
  const staff = await currentStaff();
  // No staff session: the admin surface doesn't exist for this request.
  if (staff === null) notFound();

  const form = read(formData);
  if (!form.success) redirect("/admin/review?error=invalid");
  const { kind, id, decision, reasonCode, revision } = form.data;
  const back = `/admin/review/${kind}/${encodeURIComponent(id)}`;
  const input =
    kind === "flag"
      ? { kind, flagId: id, decision, reasonCode, ...(revision !== undefined ? { revision: Number(revision) } : {}) }
      : { kind, bookId: id, decision, reasonCode };

  const { db, safetyMetrics, appEnv } = await getBindings();
  let outcome: Awaited<ReturnType<typeof decideReviewItem>>;
  try {
    outcome = await decideReviewItem({ db, actor: staff }, input as Parameters<typeof decideReviewItem>[1]);
  } catch (error) {
    if (error instanceof ReviewNotAllowedError) redirect(`${back}?error=${error.reason}`);
    if (error instanceof InvalidInputError) redirect(`${back}?error=invalid`);
    if (error instanceof AccessDeniedError) {
      serverLog.log("warn", "review.decision_refused", { error: errorName(error), reason: error.reason });
      notFound();
    }
    throw error;
  }

  if (outcome.resolved !== null) {
    const r = outcome.resolved;
    recordReviewMetric(
      safetyMetrics,
      appEnv,
      { item: r.item, source: r.source, category: r.category ?? "none", decision: r.decision, msToResolve: Math.round(r.msToResolve) },
      serverLog,
    );
  }
  serverLog.log("info", "review.decided", { kind, decision });
  redirect(outcome.resolved !== null ? "/admin/review?decided=1" : `${back}?decided=1`);
}
