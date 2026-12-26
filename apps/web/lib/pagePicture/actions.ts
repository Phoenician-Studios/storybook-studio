"use server";

import { AccessDeniedError, InvalidInputError, getMagicPolishStatus, requestPagePicture } from "@storybook-studio/db/access";
import type { Actor } from "@storybook-studio/policy";
import { z } from "zod";
import type { PictureRequestResult } from "@/components/editor/useAiPictureRequest";
import { currentChild, currentParent } from "@/lib/auth";
import { getBindings } from "@/lib/bindings";
import { errorName, serverLog } from "@/lib/log";
import { enqueueImageRequest } from "@/lib/magicPolish/enqueue";
import { pagePicturesOpen } from "@/lib/magicPolish/open";

// Server actions for page pictures (SS-237), like Magic Polish's
// (lib/magicPolish/actions.ts) and run by the same job:
//
// - `requestPagePictureAction({ pageId })` asks for storybook pictures of the
//   words saved on the page. The page is the only input: no prompt and no
//   words from the browser. The data-access layer checks the policy (own
//   family, may change the picture, VPC, ai_features) and AI level Full,
//   records one request, and its ID goes on the ai-jobs queue. First this
//   action checks that page pictures are open on the page
//   (`pagePicturesOpen`), the check that shows the panel.
// - `pagePictureStatusAction({ pageId })` says how the latest one is going.
//
// The actor is the verified session (the kid-mode child first, else the
// parent), never the request. A page with no words, or a words-only layout,
// is explained, since the author can change it; every other refusal is one
// generic outcome.

const pageInput = z.object({ pageId: z.string().min(1).max(64) }).strict();

/** What the author can put right themselves. */
export type PagePictureRefusal = "no_words" | "words_only";
export type PagePictureActionResult = PictureRequestResult<PagePictureRefusal>;

async function sessionActor(): Promise<Actor | null> {
  return (await currentChild()) ?? (await currentParent());
}

function refused(error: unknown, event: string): { readonly ok: false; readonly reason: "failed" } {
  if (error instanceof AccessDeniedError || error instanceof InvalidInputError) {
    serverLog.log("warn", event, { error: errorName(error) });
    return { ok: false, reason: "failed" };
  }
  throw error;
}

/** Ask for pictures of the page's saved words. They are offered, never chosen; the author's drawing is never changed. */
export async function requestPagePictureAction(input: unknown): Promise<PagePictureActionResult> {
  const parsed = pageInput.safeParse(input);
  if (!parsed.success) return { ok: false, reason: "failed" };
  const actor = await sessionActor();
  if (!actor) return { ok: false, reason: "signed_out" };
  const { db } = await getBindings();
  const access = { db, actor };
  const { pageId } = parsed.data;

  let asked;
  try {
    if (!(await pagePicturesOpen(access, pageId))) {
      serverLog.log("warn", "page_picture.request_refused", { error: "closed" });
      return { ok: false, reason: "failed" };
    }
    asked = await requestPagePicture(access, { pageId });
  } catch (error) {
    if (error instanceof InvalidInputError && error.field === "text") return { ok: false, reason: "no_words" };
    if (error instanceof InvalidInputError && error.field === "layout") return { ok: false, reason: "words_only" };
    return refused(error, "page_picture.request_refused");
  }
  if (asked.created && !(await enqueueImageRequest(access, asked.request))) return { ok: false, reason: "failed" };
  return { ok: true, request: { status: asked.request.status, versionsSaved: asked.request.versionsSaved } };
}

/** The page's latest page picture request: its status and how many pictures it stored. Never why it failed. */
export async function pagePictureStatusAction(input: unknown): Promise<PictureRequestResult> {
  const parsed = pageInput.safeParse(input);
  if (!parsed.success) return { ok: false, reason: "failed" };
  const actor = await sessionActor();
  if (!actor) return { ok: false, reason: "signed_out" };
  const { db } = await getBindings();
  try {
    const latest = await getMagicPolishStatus({ db, actor }, { pageId: parsed.data.pageId, feature: "page_picture" });
    return { ok: true, request: latest === null ? null : { status: latest.status, versionsSaved: latest.versionsSaved } };
  } catch (error) {
    return refused(error, "page_picture.status_refused");
  }
}
