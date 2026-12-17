"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { CharacterListResult, CharacterRemoveResult, CharacterTile, CharacterUploadResult } from "@/lib/editor/characterTypes";

/** A character as the panel shows it: its picture kept in this tab (a blob: URL), since signed URLs last minutes. */
export interface LibraryTile {
  readonly id: string;
  /** A blob: URL of the picture, or null while it loads (or if it didn't). */
  readonly src: string | null;
  readonly canRemove: boolean;
}

export type SaveOutcome = "saved" | "full" | "failed";

/** The family's character library in the editor (SS-75). */
export interface CharacterLibrary {
  readonly tiles: readonly LibraryTile[];
  readonly full: boolean;
  /** Upload a cut-out PNG as a new character, then reload the library. */
  save(png: Blob): Promise<SaveOutcome>;
  /** Remove one from the library (pages it was placed on keep it). */
  remove(id: string): Promise<boolean>;
}

export interface LibraryActions {
  startSave(input: { pageId: string; byteSize: number }): Promise<CharacterUploadResult>;
  list(input: { bookId: string }): Promise<CharacterListResult>;
  remove(input: { characterId: string }): Promise<CharacterRemoveResult>;
  put(url: string, png: Blob): Promise<boolean>;
  /** Fetch a signed URL into a blob: URL kept in this tab. Tests pass a fake. */
  load(url: string): Promise<string>;
}

export async function loadAsObjectUrl(url: string): Promise<string> {
  const response = await fetch(url, { credentials: "same-origin" });
  if (!response.ok) throw new Error("Character picture didn't load");
  return URL.createObjectURL(await response.blob());
}

/**
 * Keeps the family's characters for the editor: each picture is fetched once
 * through its signed URL and kept as a blob: URL, so placing one later never
 * needs a URL that has expired. Saving and removing reload the list.
 */
export function useCharacterLibrary({
  bookId,
  pageId,
  initial,
  limit,
  actions,
}: {
  bookId: string;
  pageId: string;
  initial: readonly CharacterTile[];
  /** Most characters a family keeps (the server refuses more). */
  limit: number;
  actions: LibraryActions;
}): CharacterLibrary {
  const [characters, setCharacters] = useState<readonly CharacterTile[]>(initial);
  const [sources, setSources] = useState<ReadonlyMap<string, string>>(new Map());
  const loading = useRef(new Set<string>());
  const objectUrls = useRef(new Map<string, string>());
  const latest = useRef(actions);
  useEffect(() => {
    latest.current = actions;
  }, [actions]);

  useEffect(() => {
    for (const c of characters) {
      if (objectUrls.current.has(c.id) || loading.current.has(c.id)) continue;
      loading.current.add(c.id);
      latest.current
        .load(c.imageUrl)
        .then((src) => {
          objectUrls.current.set(c.id, src);
          setSources((was) => new Map(was).set(c.id, src));
        })
        .catch(() => undefined)
        .finally(() => loading.current.delete(c.id));
    }
  }, [characters]);

  useEffect(() => {
    const urls = objectUrls.current;
    return () => {
      for (const src of urls.values()) URL.revokeObjectURL?.(src);
    };
  }, []);

  const reload = useCallback(async () => {
    const result = await latest.current.list({ bookId });
    if (result.ok) setCharacters(result.characters);
  }, [bookId]);

  const full = characters.length >= limit;
  const save = useCallback(
    async (png: Blob): Promise<SaveOutcome> => {
      if (full) return "full";
      const ticket = await latest.current.startSave({ pageId, byteSize: png.size });
      if (!ticket.ok) return "failed";
      if (!(await latest.current.put(ticket.url, png))) return "failed";
      await reload();
      return "saved";
    },
    [full, pageId, reload],
  );
  const remove = useCallback(
    async (id: string): Promise<boolean> => {
      const result = await latest.current.remove({ characterId: id });
      if (!result.ok) return false;
      setCharacters((was) => was.filter((c) => c.id !== id));
      return true;
    },
    [],
  );

  return {
    tiles: characters.map((c) => ({ id: c.id, src: sources.get(c.id) ?? null, canRemove: c.canRemove })),
    full,
    save,
    remove,
  };
}
