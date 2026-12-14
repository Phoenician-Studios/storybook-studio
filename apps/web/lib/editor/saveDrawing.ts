import type { DrawingUploadResult, SetDrawingResult } from "./drawingActions";

// The client half of saving a page's drawing (SS-73 step 4): ask for a signed
// upload URL, PUT the PNG there (same origin, the token is the only
// credential), then put the new file on the page. The server checks the
// policy at both steps.

export interface DrawingSaveSteps {
  startUpload(input: { bookId: string; byteSize: number }): Promise<DrawingUploadResult>;
  setDrawing(input: { pageId: string; assetId: string }): Promise<SetDrawingResult>;
  put(url: string, png: Blob): Promise<boolean>;
}

export async function putPng(url: string, png: Blob): Promise<boolean> {
  const response = await fetch(url, { method: "PUT", body: png, headers: { "content-type": "image/png" }, credentials: "same-origin" });
  return response.ok;
}

/** Save one PNG as the page's drawing. False when any step was refused or failed. */
export async function saveDrawingPng(png: Blob, target: { bookId: string; pageId: string }, steps: DrawingSaveSteps): Promise<boolean> {
  if (png.size === 0) return false;
  const ticket = await steps.startUpload({ bookId: target.bookId, byteSize: png.size });
  if (!ticket.ok) return false;
  if (!(await steps.put(ticket.url, png))) return false;
  return (await steps.setDrawing({ pageId: target.pageId, assetId: ticket.assetId })).ok;
}
