"use server";

import {
  AccessDeniedError,
  DeletionOnHoldError,
  InvalidInputError,
  createCharacterUpload,
  deleteCharacter,
  listCharacters,
  maxCharacterBytes,
} from "@storybook-studio/db/access";
import type { Actor } from "@storybook-studio/policy";
import { z } from "zod";
import { currentChild, currentParent } from "@/lib/auth";
import { getBindings } from "@/lib/bindings";
import { errorName, serverLog } from "@/lib/log";
import type { CharacterListResult, CharacterRemoveResult, CharacterUploadResult } from "./characterTypes";

// Server actions for the family's character library (SS-75). Saving one: the
// editor cuts the drawing (or part of it) out as a PNG, asks for a signed
// upload URL (`page.read` on the page and `character.create` on its family:
// VPC, the family's parents and children only), then PUTs the bytes there.
// Listing (`character.list`) gives fresh signed URLs; removing is
// `asset.delete` on the picture. Placing a character is drawing: it saves
// with the page's picture. The actor is the verified session (the kid-mode
// child first, else the parent), never the request. Refusals come back as
// one generic outcome; only the error name is logged.

const saveInput = z.object({ pageId: z.string().min(1).max(64), byteSize: z.number().int().positive().max(maxCharacterBytes) }).strict();
const listInput = z.object({ bookId: z.string().min(1).max(64) }).strict();
const removeInput = z.object({ characterId: z.string().min(1).max(64) }).strict();

async function sessionActor(): Promise<Actor | null> {
  return (await currentChild()) ?? (await currentParent());
}

function refused(event: string, error: unknown): { ok: false; reason: "failed" } {
  if (error instanceof AccessDeniedError || error instanceof InvalidInputError || error instanceof DeletionOnHoldError) {
    serverLog.log("warn", event, { error: errorName(error) });
    return { ok: false, reason: "failed" };
  }
  throw error;
}

/** A signed URL to upload one character's PNG, cut from this page's picture. */
export async function startCharacterSaveAction(input: unknown): Promise<CharacterUploadResult> {
  const parsed = saveInput.safeParse(input);
  if (!parsed.success) return { ok: false, reason: "failed" };
  const actor = await sessionActor();
  if (!actor) return { ok: false, reason: "signed_out" };
  const { db, media } = await getBindings();
  try {
    const ticket = await createCharacterUpload({ db, actor }, media, parsed.data.pageId, { contentType: "image/png", byteSize: parsed.data.byteSize });
    return { ok: true, characterId: ticket.characterId, url: ticket.url };
  } catch (error) {
    return refused("character.save_refused", error);
  }
}

/** The family's characters, with fresh signed picture URLs, for the editor of one of its books. */
export async function listCharactersAction(input: unknown): Promise<CharacterListResult> {
  const parsed = listInput.safeParse(input);
  if (!parsed.success) return { ok: false, reason: "failed" };
  const actor = await sessionActor();
  if (!actor) return { ok: false, reason: "signed_out" };
  const { db, media } = await getBindings();
  try {
    const characters = await listCharacters({ db, actor }, media, parsed.data.bookId);
    return { ok: true, characters: characters.map(({ id, imageUrl, canRemove }) => ({ id, imageUrl, canRemove })) };
  } catch (error) {
    return refused("character.list_refused", error);
  }
}

/** Remove a character from the library. Pages it was placed on keep it. */
export async function removeCharacterAction(input: unknown): Promise<CharacterRemoveResult> {
  const parsed = removeInput.safeParse(input);
  if (!parsed.success) return { ok: false, reason: "failed" };
  const actor = await sessionActor();
  if (!actor) return { ok: false, reason: "signed_out" };
  const { db, media } = await getBindings();
  try {
    await deleteCharacter({ db, actor }, media.bucket, parsed.data.characterId);
    return { ok: true };
  } catch (error) {
    return refused("character.remove_refused", error);
  }
}
