"use server";

import { AccessDeniedError, InvalidInputError, createAssetUpload, maxUploadBytes, setPageDrawing } from "@storybook-studio/db/access";
import type { Actor } from "@storybook-studio/policy";
import { z } from "zod";
import { currentChild, currentParent } from "@/lib/auth";
import { getBindings } from "@/lib/bindings";
import { errorName, serverLog } from "@/lib/log";
import { moderateStoredImage } from "@/lib/moderation/server";

// Server actions that save a page's drawing (SS-73 step 4). The editor
// exports the drawing as a PNG, asks for a signed upload URL
// (`asset.upload`: VPC, and the actor may add to the book), PUTs the bytes
// there, then puts the new file on the page (`page.update`). The actor is the
// verified session (the kid-mode child first, else the parent), never the
// request. Refusals come back as one generic outcome; only the error name is logged.

const uploadInput = z
  .object({ bookId: z.string().min(1).max(64), byteSize: z.number().int().positive().max(maxUploadBytes) })
  .strict();
const setInput = z.object({ pageId: z.string().min(1).max(64), assetId: z.string().min(1).max(64) }).strict();

export type DrawingUploadResult =
  | { readonly ok: true; readonly assetId: string; readonly url: string }
  | { readonly ok: false; readonly reason: "signed_out" | "failed" };
export type SetDrawingResult = { readonly ok: true } | { readonly ok: false; readonly reason: "signed_out" | "failed" };

async function sessionActor(): Promise<Actor | null> {
  return (await currentChild()) ?? (await currentParent());
}

function refused(event: string, error: unknown): { ok: false; reason: "failed" } {
  if (error instanceof AccessDeniedError || error instanceof InvalidInputError) {
    serverLog.log("warn", event, { error: errorName(error) });
    return { ok: false, reason: "failed" };
  }
  throw error;
}

/** A signed URL to upload one drawing PNG to the book. */
export async function startDrawingUploadAction(input: unknown): Promise<DrawingUploadResult> {
  const parsed = uploadInput.safeParse(input);
  if (!parsed.success) return { ok: false, reason: "failed" };
  const actor = await sessionActor();
  if (!actor) return { ok: false, reason: "signed_out" };
  const { db, media } = await getBindings();
  try {
    const ticket = await createAssetUpload({ db, actor }, media, parsed.data.bookId, { kind: "drawing", contentType: "image/png", byteSize: parsed.data.byteSize });
    return { ok: true, assetId: ticket.assetId, url: ticket.url };
  } catch (error) {
    return refused("drawing.upload_refused", error);
  }
}

/** Put an uploaded drawing on the page. The drawing it replaces is deleted. */
export async function setPageDrawingAction(input: unknown): Promise<SetDrawingResult> {
  const parsed = setInput.safeParse(input);
  if (!parsed.success) return { ok: false, reason: "failed" };
  const actor = await sessionActor();
  if (!actor) return { ok: false, reason: "signed_out" };
  const { db, media } = await getBindings();
  try {
    await setPageDrawing({ db, actor }, media.bucket, parsed.data.pageId, parsed.data.assetId);
  } catch (error) {
    return refused("drawing.save_refused", error);
  }
  // SS-107: check the saved drawing with image moderation (when a vendor is
  // configured and the flag is on). It never fails the save; the result is
  // never shown to the child (a blocked drawing is hidden from preview and
  // print, and goes to the staff review queue).
  await moderateStoredImage({ db, actor }, parsed.data.assetId);
  return { ok: true };
}
