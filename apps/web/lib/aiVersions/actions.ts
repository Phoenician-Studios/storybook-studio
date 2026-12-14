"use server";

import { AccessDeniedError, InvalidInputError, chooseAiVersion, keepOriginalDrawing, type AccessContext, type PageAiVersions } from "@storybook-studio/db/access";
import type { Actor } from "@storybook-studio/policy";
import { z } from "zod";
import { currentChild, currentParent } from "@/lib/auth";
import { getBindings } from "@/lib/bindings";
import { errorName, serverLog } from "@/lib/log";
import type { PagePictureView } from "@/components/ai/types";
import { pagePictureView } from "./view";

// Server actions for AI versions of a page's picture (SS-86): put an AI
// version in the book, or the one-tap undo back to the child's original.
// The actor is the verified session (the kid-mode child first, else the
// parent), never the request. The data-access layer checks the policy:
// own family, may change the page, VPC, and ai_features consent for choosing
// (never for undo). Failures come back as one generic outcome.

const pageInput = z.object({ pageId: z.string().min(1).max(64) }).strict();
const chooseInput = z.object({ pageId: z.string().min(1).max(64), versionId: z.string().min(1).max(64) }).strict();

export type AiVersionActionResult = { readonly ok: true; readonly picture: PagePictureView } | { readonly ok: false; readonly reason: "signed_out" | "failed" };

async function sessionActor(): Promise<Actor | null> {
  return (await currentChild()) ?? (await currentParent());
}

async function run(action: (access: AccessContext) => Promise<PageAiVersions>): Promise<AiVersionActionResult> {
  const actor = await sessionActor();
  if (!actor) return { ok: false, reason: "signed_out" };
  const { db, media } = await getBindings();
  const access = { db, actor };
  try {
    return { ok: true, picture: await pagePictureView(access, media, await action(access)) };
  } catch (error) {
    if (error instanceof AccessDeniedError || error instanceof InvalidInputError) {
      serverLog.log("warn", "ai_version.refused", { error: errorName(error) });
      return { ok: false, reason: "failed" };
    }
    throw error;
  }
}

/** Put one AI version of the page's picture in the book. The original stays stored. */
export async function chooseAiVersionAction(input: unknown): Promise<AiVersionActionResult> {
  const parsed = chooseInput.safeParse(input);
  if (!parsed.success) return { ok: false, reason: "failed" };
  return run((access) => chooseAiVersion(access, { pageId: parsed.data.pageId, slot: "drawing", versionId: parsed.data.versionId }));
}

/** One-tap undo: put the child's original drawing back in the book. */
export async function keepOriginalDrawingAction(input: unknown): Promise<AiVersionActionResult> {
  const parsed = pageInput.safeParse(input);
  if (!parsed.success) return { ok: false, reason: "failed" };
  return run((access) => keepOriginalDrawing(access, { pageId: parsed.data.pageId, slot: "drawing" }));
}
