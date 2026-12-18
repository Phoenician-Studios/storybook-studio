// What the paper-drawing server actions (SS-74) return, apart from the
// actions themselves so client code can use the types without reaching the
// data-access layer.

/** One of a paper drawing's two pictures, as the editor gets it. */
export interface PaperPictureView {
  /** A short-lived signed URL (same origin), or null while image moderation hasn't passed it. */
  readonly url: string | null;
}

/** A paper drawing as the editor shows it. */
export interface PaperDrawingTile {
  readonly id: string;
  /** The photo as it was (upright, no metadata). */
  readonly original: PaperPictureView;
  /** The cleaned-up picture, or null when clean-up didn't run (AI level Off). */
  readonly cleaned: PaperPictureView | null;
  readonly canRemove: boolean;
}

/** Photo types the editor sends (no SVG, no HEIC). */
export const paperPhotoTypes = ["image/jpeg", "image/png", "image/webp"] as const;

export type Failure = { readonly ok: false; readonly reason: "signed_out" | "off" | "failed" };
export type PaperUploadResult = { readonly ok: true; readonly paperDrawingId: string; readonly url: string } | Failure;
export type PaperProcessResult = { readonly ok: true; readonly drawing: PaperDrawingTile } | Failure;
export type PaperListResult = { readonly ok: true; readonly drawings: readonly PaperDrawingTile[] } | Failure;
export type PaperRemoveResult = { readonly ok: true } | Failure;
