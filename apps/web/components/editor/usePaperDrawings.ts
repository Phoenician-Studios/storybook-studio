"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { PaperDrawingTile, PaperListResult, PaperProcessResult, PaperRemoveResult, PaperUploadResult } from "@/lib/editor/paperDrawingTypes";
import { noteActionError } from "@/lib/outdatedPage";
import { paperPhotoTypes } from "@/lib/editor/paperDrawingTypes";

/** Largest photo the editor sends (the server checks again). */
export const maxPaperPhotoBytes = 15 * 1024 * 1024;

/** A paper drawing as the panel shows it: each picture kept in this tab (a blob: URL), since signed URLs last minutes. */
export interface PaperTile {
  readonly id: string;
  /** The photo as it was, or null while it's being checked (or loading). */
  readonly original: string | null;
  /** The cleaned-up picture, or null while it's being checked, loading, or when there is none. */
  readonly cleaned: string | null;
  /** Whether a cleaned-up picture exists (it may still be being checked). */
  readonly hasCleaned: boolean;
  /** Image moderation hasn't passed any of its pictures yet. */
  readonly checking: boolean;
  readonly canRemove: boolean;
}

export type PaperUploadOutcome = "sent" | "wrong_type" | "too_big" | "off" | "failed";

/** Photos of paper drawings in the editor (SS-74). */
export interface PaperDrawingTray {
  readonly tiles: readonly PaperTile[];
  /** Photo upload is on for this family (display only: the server checks again). */
  readonly enabled: boolean;
  /** What is happening to a photo just taken. */
  readonly step: "sending" | "cleaning" | null;
  upload(file: File): Promise<PaperUploadOutcome>;
  remove(id: string): Promise<boolean>;
}

export interface PaperActions {
  startUpload(input: { pageId: string; contentType: string; byteSize: number }): Promise<PaperUploadResult>;
  process(input: { paperDrawingId: string }): Promise<PaperProcessResult>;
  list(input: { bookId: string }): Promise<PaperListResult>;
  remove(input: { paperDrawingId: string }): Promise<PaperRemoveResult>;
  put(url: string, file: Blob, contentType: string): Promise<boolean>;
  /** Fetch a signed URL into a blob: URL kept in this tab. Tests pass a fake. */
  load(url: string): Promise<string>;
}

/** PUT a photo to its signed upload URL. */
export async function putPhoto(url: string, file: Blob, contentType: string): Promise<boolean> {
  const response = await fetch(url, { method: "PUT", body: file, headers: { "content-type": contentType }, credentials: "same-origin" });
  return response.ok;
}

function isPhotoType(type: string): boolean {
  return (paperPhotoTypes as readonly string[]).includes(type);
}

/**
 * The book's paper drawings for the editor: each picture moderation passed
 * is fetched once through its signed URL and kept as a blob: URL. Uploading
 * sends the photo, asks the server to process it, then reloads the list.
 */
export function usePaperDrawings({
  bookId,
  pageId,
  initial,
  enabled,
  actions,
}: {
  bookId: string;
  pageId: string;
  initial: readonly PaperDrawingTile[];
  enabled: boolean;
  actions: PaperActions;
}): PaperDrawingTray {
  const [drawings, setDrawings] = useState<readonly PaperDrawingTile[]>(initial);
  const [sources, setSources] = useState<ReadonlyMap<string, string>>(new Map());
  const [step, setStep] = useState<"sending" | "cleaning" | null>(null);
  const loading = useRef(new Set<string>());
  const objectUrls = useRef(new Map<string, string>());
  const latest = useRef(actions);
  useEffect(() => {
    latest.current = actions;
  }, [actions]);

  useEffect(() => {
    for (const d of drawings) {
      for (const [which, picture] of [
        ["original", d.original],
        ["cleaned", d.cleaned],
      ] as const) {
        const key = `${d.id}:${which}`;
        if (!picture?.url || objectUrls.current.has(key) || loading.current.has(key)) continue;
        loading.current.add(key);
        latest.current
          .load(picture.url)
          .then((src) => {
            objectUrls.current.set(key, src);
            setSources((was) => new Map(was).set(key, src));
          })
          .catch(() => undefined)
          .finally(() => loading.current.delete(key));
      }
    }
  }, [drawings]);

  useEffect(() => {
    const urls = objectUrls.current;
    return () => {
      for (const src of urls.values()) URL.revokeObjectURL?.(src);
    };
  }, []);

  const reload = useCallback(async () => {
    const result = await latest.current.list({ bookId });
    if (result.ok) setDrawings(result.drawings);
  }, [bookId]);

  // Ask again once on opening while something is being checked: listing retries the check (SS-107).
  const anyChecking = drawings.some((d) => !d.original.url && !d.cleaned?.url);
  const askedAgain = useRef(false);
  useEffect(() => {
    if (!anyChecking || askedAgain.current) return;
    askedAgain.current = true;
    void reload();
  }, [anyChecking, reload]);

  const upload = useCallback(
    async (file: File): Promise<PaperUploadOutcome> => {
      if (!isPhotoType(file.type)) return "wrong_type";
      if (file.size <= 0 || file.size > maxPaperPhotoBytes) return "too_big";
      setStep("sending");
      try {
        const ticket = await latest.current.startUpload({ pageId, contentType: file.type, byteSize: file.size });
        if (!ticket.ok) return ticket.reason === "off" ? "off" : "failed";
        if (!(await latest.current.put(ticket.url, file, file.type))) return "failed";
        setStep("cleaning");
        const processed = await latest.current.process({ paperDrawingId: ticket.paperDrawingId });
        if (!processed.ok) return processed.reason === "off" ? "off" : "failed";
        await reload();
        return "sent";
      } catch (error) {
        noteActionError(error);
        return "failed";
      } finally {
        setStep(null);
      }
    },
    [pageId, reload],
  );

  const remove = useCallback(async (id: string): Promise<boolean> => {
    const result = await latest.current.remove({ paperDrawingId: id });
    if (!result.ok) return false;
    setDrawings((was) => was.filter((d) => d.id !== id));
    return true;
  }, []);

  return {
    tiles: drawings.map((d) => ({
      id: d.id,
      original: sources.get(`${d.id}:original`) ?? null,
      cleaned: sources.get(`${d.id}:cleaned`) ?? null,
      hasCleaned: d.cleaned !== null,
      checking: !d.original.url && !d.cleaned?.url,
      canRemove: d.canRemove,
    })),
    enabled,
    step,
    upload,
    remove,
  };
}
