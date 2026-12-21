"use server";

import {
  AccessDeniedError,
  InvalidInputError,
  abandonMagicPolishRequest,
  getMagicPolishStatus,
  magicPolishStyles,
  requestMagicPolish,
  type MagicPolishRequestView,
} from "@storybook-studio/db/access";
import { aiJob } from "@storybook-studio/jobs/messages";
import type { Actor } from "@storybook-studio/policy";
import { z } from "zod";
import { currentChild, currentParent } from "@/lib/auth";
import { getBindings } from "@/lib/bindings";
import { errorName, serverLog } from "@/lib/log";
import { magicPolishOpen } from "./open";

// Server actions for Magic Polish (SS-83). The picker (SS-84) calls them:
//
// - `requestMagicPolishAction({ pageId, style })` asks for polished versions
//   of the page's current original drawing. The only input is the page and
//   a style step (the SS-85 slider; "close", the "My drawing" end, by
//   default): no prompt, no text box. The data-access layer checks the
//   policy (own family, may change the picture, VPC, ai_features) and AI
//   level Full on the server, records one request, and this action puts its
//   ID on the ai-jobs queue. First this action checks that Magic Polish is
//   open on the page (SS-84, `magicPolishOpen`: level Full, the provider
//   allowed, the kill switch and the `magic_polish` flag on), the same check
//   that shows the editor's entry. The job checks everything again when it runs.
// - `magicPolishStatusAction({ pageId })` says whether the page's latest
//   request is queued, running, done or failed, and how many versions it
//   stored. The versions themselves come from `listAiVersions` once image
//   moderation passed them.
//
// The actor is the verified session (the kid-mode child first, else the
// parent), never the request. Every refusal is one generic outcome.

const requestInput = z.object({ pageId: z.string().min(1).max(64), style: z.enum(magicPolishStyles).optional() }).strict();
const statusInput = z.object({ pageId: z.string().min(1).max(64) }).strict();

export type MagicPolishStatus = Pick<MagicPolishRequestView, "status" | "versionsSaved">;

export type MagicPolishActionResult =
  | { readonly ok: true; readonly request: MagicPolishStatus | null }
  | { readonly ok: false; readonly reason: "signed_out" | "failed" };

async function sessionActor(): Promise<Actor | null> {
  return (await currentChild()) ?? (await currentParent());
}

function refused(error: unknown, event: string): MagicPolishActionResult {
  if (error instanceof AccessDeniedError || error instanceof InvalidInputError) {
    serverLog.log("warn", event, { error: errorName(error) });
    return { ok: false, reason: "failed" };
  }
  throw error;
}

/** Ask for Magic Polish on the page's picture. The original is never changed; the versions are offered, never chosen. */
export async function requestMagicPolishAction(input: unknown): Promise<MagicPolishActionResult> {
  const parsed = requestInput.safeParse(input);
  if (!parsed.success) return { ok: false, reason: "failed" };
  const actor = await sessionActor();
  if (!actor) return { ok: false, reason: "signed_out" };
  const { db, aiJobsQueue } = await getBindings();
  const access = { db, actor };
  const pageId = parsed.data.pageId;

  let asked;
  try {
    if (!(await magicPolishOpen(access, pageId))) {
      serverLog.log("warn", "magic_polish.request_refused", { error: "closed" });
      return { ok: false, reason: "failed" };
    }
    asked = await requestMagicPolish(access, { pageId, style: parsed.data.style ?? "close" });
  } catch (error) {
    return refused(error, "magic_polish.request_refused");
  }
  const view = { status: asked.request.status, versionsSaved: asked.request.versionsSaved };
  if (!asked.created) return { ok: true, request: view };

  const requestId = asked.request.requestId;
  try {
    if (aiJobsQueue === undefined) throw new Error("AI_JOBS_QUEUE is not bound");
    await aiJobsQueue.send(aiJob.parse({ v: 1, jobId: crypto.randomUUID(), enqueuedAt: new Date().toISOString(), kind: "ai-jobs.run", aiRequestId: requestId }));
  } catch (error) {
    // Nothing will run it: give it up, so the page can be asked again.
    serverLog.log("error", "magic_polish.enqueue_failed", { error: errorName(error) });
    await abandonMagicPolishRequest(access, { pageId, requestId }).catch(() => undefined);
    return { ok: false, reason: "failed" };
  }
  return { ok: true, request: view };
}

/** The page's latest Magic Polish request: its status and how many versions it stored. Never why it failed. */
export async function magicPolishStatusAction(input: unknown): Promise<MagicPolishActionResult> {
  const parsed = statusInput.safeParse(input);
  if (!parsed.success) return { ok: false, reason: "failed" };
  const actor = await sessionActor();
  if (!actor) return { ok: false, reason: "signed_out" };
  const { db } = await getBindings();
  try {
    const latest = await getMagicPolishStatus({ db, actor }, { pageId: parsed.data.pageId });
    return { ok: true, request: latest === null ? null : { status: latest.status, versionsSaved: latest.versionsSaved } };
  } catch (error) {
    return refused(error, "magic_polish.status_refused");
  }
}
