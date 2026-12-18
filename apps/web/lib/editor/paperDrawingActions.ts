"use server";

import {
  AccessDeniedError,
  DeletionOnHoldError,
  InvalidInputError,
  createPaperDrawingUpload,
  deletePaperDrawing,
  listPaperDrawings,
  maxPaperDrawingBytes,
  processPaperDrawing,
  type PaperDrawingView,
} from "@storybook-studio/db/access";
import type { Actor } from "@storybook-studio/policy";
import { z } from "zod";
import { currentChild, currentParent } from "@/lib/auth";
import { getBindings } from "@/lib/bindings";
import { errorName, serverLog } from "@/lib/log";
import { moderateStoredImage } from "@/lib/moderation/server";
import { paperDrawingProcessorFor } from "@/lib/paperDrawing/server";
import { paperPhotoTypes, type PaperDrawingTile, type PaperListResult, type PaperProcessResult, type PaperRemoveResult, type PaperUploadResult } from "./paperDrawingTypes";

// Server actions for photos of paper drawings (SS-74). Uploading one: ask for
// a signed upload URL (`page.illustrate` and `asset.upload`: VPC first), PUT
// the photo there, then ask for it to be processed (the uploader only):
// metadata removed, the original kept upright, the clean-up made, both held
// until image moderation (SS-107) passes them, which runs straight after.
// Both steps are off (`reason: "off"`) unless photo upload is on for the
// family (`paperDrawingProcessorFor`: the Cloudflare Images binding and the
// `paper-drawing-upload` flag, which stays off until SS-108). Listing and
// removing work whatever the flag, so a family can always see and delete
// what it uploaded; listing also retries image moderation on pictures still
// held. The actor is the verified session (the kid-mode child
// first, else the parent), never the request. Refusals come back as one
// generic outcome; only the error name is logged.

const uploadInput = z
  .object({
    pageId: z.string().min(1).max(64),
    contentType: z.enum(paperPhotoTypes),
    byteSize: z.number().int().positive().max(maxPaperDrawingBytes),
  })
  .strict();
const idInput = z.object({ paperDrawingId: z.string().min(1).max(64) }).strict();
const listInput = z.object({ bookId: z.string().min(1).max(64) }).strict();

async function sessionActor(): Promise<Actor | null> {
  return (await currentChild()) ?? (await currentParent());
}

function familyOf(actor: Actor): string | null {
  return actor.kind === "parent" || actor.kind === "child" ? actor.familyId : null;
}

function refused(event: string, error: unknown): { ok: false; reason: "failed" } {
  if (error instanceof AccessDeniedError || error instanceof InvalidInputError || error instanceof DeletionOnHoldError) {
    serverLog.log("warn", event, { error: errorName(error) });
    return { ok: false, reason: "failed" };
  }
  throw error;
}

function tile(view: PaperDrawingView): PaperDrawingTile {
  return {
    id: view.id,
    original: { url: view.original.url },
    cleaned: view.cleaned ? { url: view.cleaned.url } : null,
    canRemove: view.canRemove,
  };
}

/** A signed URL to upload one photo of a paper drawing for this page. */
export async function startPaperDrawingUploadAction(input: unknown): Promise<PaperUploadResult> {
  const parsed = uploadInput.safeParse(input);
  if (!parsed.success) return { ok: false, reason: "failed" };
  const actor = await sessionActor();
  if (!actor) return { ok: false, reason: "signed_out" };
  const familyId = familyOf(actor);
  if (familyId === null || (await paperDrawingProcessorFor(familyId)) === null) return { ok: false, reason: "off" };
  const { db, media } = await getBindings();
  try {
    const { pageId, contentType, byteSize } = parsed.data;
    const ticket = await createPaperDrawingUpload({ db, actor }, media, pageId, { contentType, byteSize });
    return { ok: true, paperDrawingId: ticket.paperDrawingId, url: ticket.url };
  } catch (error) {
    return refused("paper_drawing.upload_refused", error);
  }
}

/**
 * Process an uploaded photo, then run image moderation on what was stored.
 * Moderation never fails the upload: a check that can't run (switched off
 * today) leaves both pictures held, never shown.
 */
export async function processPaperDrawingAction(input: unknown): Promise<PaperProcessResult> {
  const parsed = idInput.safeParse(input);
  if (!parsed.success) return { ok: false, reason: "failed" };
  const actor = await sessionActor();
  if (!actor) return { ok: false, reason: "signed_out" };
  const familyId = familyOf(actor);
  const processor = familyId === null ? null : await paperDrawingProcessorFor(familyId);
  if (processor === null) return { ok: false, reason: "off" };
  const { db, media } = await getBindings();
  const access = { db, actor };
  let processed: Awaited<ReturnType<typeof processPaperDrawing>>;
  try {
    processed = await processPaperDrawing(access, media, processor, parsed.data.paperDrawingId);
  } catch (error) {
    if (error instanceof AccessDeniedError || error instanceof InvalidInputError) return refused("paper_drawing.process_refused", error);
    serverLog.log("warn", "paper_drawing.process_failed", { error: errorName(error) });
    return { ok: false, reason: "failed" };
  }
  for (const assetId of processed.storedAssetIds) await moderateStoredImage(access, assetId);
  // The editor lists the book's drawings again next, which picks up a picture moderation just passed.
  return { ok: true, drawing: tile(processed.view) };
}

/** The book's paper drawings, with fresh signed URLs for those moderation passed. */
export async function listPaperDrawingsAction(input: unknown): Promise<PaperListResult> {
  const parsed = listInput.safeParse(input);
  if (!parsed.success) return { ok: false, reason: "failed" };
  const actor = await sessionActor();
  if (!actor) return { ok: false, reason: "signed_out" };
  const { db, media } = await getBindings();
  const access = { db, actor };
  try {
    let drawings = await listPaperDrawings(access, media, parsed.data.bookId);
    // A picture still held is checked again here (Codex, PR #88), so one whose check couldn't run at
    // upload (the vendor down, moderation off then) isn't "Being checked" forever. Only the uploader's
    // or the parent's: `awaitingModeration` lists what this actor may send. Switched off, nothing runs.
    let changed = false;
    for (const drawing of drawings) {
      for (const assetId of drawing.awaitingModeration) {
        const status = await moderateStoredImage(access, assetId);
        if (status !== null && status !== "held") changed = true;
      }
    }
    if (changed) drawings = await listPaperDrawings(access, media, parsed.data.bookId);
    return { ok: true, drawings: drawings.map(tile) };
  } catch (error) {
    return refused("paper_drawing.list_refused", error);
  }
}

/** Delete a paper drawing and its pictures. Pages it was put on keep it. */
export async function removePaperDrawingAction(input: unknown): Promise<PaperRemoveResult> {
  const parsed = idInput.safeParse(input);
  if (!parsed.success) return { ok: false, reason: "failed" };
  const actor = await sessionActor();
  if (!actor) return { ok: false, reason: "signed_out" };
  const { db, media } = await getBindings();
  try {
    await deletePaperDrawing({ db, actor }, media.bucket, parsed.data.paperDrawingId);
    return { ok: true };
  } catch (error) {
    return refused("paper_drawing.remove_refused", error);
  }
}
