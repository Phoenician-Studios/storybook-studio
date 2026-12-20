"use server";

import {
  AccessDeniedError,
  InvalidInputError,
  maxBackBlurbLength,
  maxCoverTitleLength,
  maxDedicationLength,
  setBookTheme,
  updateCoverText,
} from "@storybook-studio/db/access";
import { themeIds } from "@storybook-studio/book-layout";
import { z } from "zod";
import { currentChild, currentParent } from "@/lib/auth";
import { getBindings } from "@/lib/bindings";
import { errorName, serverLog } from "@/lib/log";

// The cover designer's saves (SS-91): the title, the back-cover blurb and the
// dedication, saved exactly as written through `updateCoverText`, which scans
// them with the story-text filter in the same batch (SS-106); and the theme
// (SS-200, `setBookTheme`). The actor is
// the verified session (the kid-mode child first, else the parent), never the
// request. Refusals come back as one generic outcome; only the error name is logged.

const saveInput = z
  .object({
    bookId: z.string().min(1).max(64),
    title: z.string().max(maxCoverTitleLength),
    backBlurb: z.string().max(maxBackBlurbLength),
    dedication: z.string().max(maxDedicationLength),
  })
  .strict();

export type SaveCoverResult =
  | { readonly ok: true; readonly personalInfo: boolean }
  | { readonly ok: false; readonly reason: "signed_out" | "failed" };

/** Save the cover's words. Reports whether the filter found personal information, so the designer can show the gentle prompt. */
export async function saveCoverTextAction(input: unknown): Promise<SaveCoverResult> {
  const parsed = saveInput.safeParse(input);
  if (!parsed.success) return { ok: false, reason: "failed" };
  const actor = (await currentChild()) ?? (await currentParent());
  if (!actor) return { ok: false, reason: "signed_out" };
  const { db } = await getBindings();
  const { bookId, title, backBlurb, dedication } = parsed.data;
  try {
    const saved = await updateCoverText({ db, actor }, bookId, { title, backBlurb, dedication });
    return { ok: true, personalInfo: saved.textCheck.personalInfo };
  } catch (error) {
    if (error instanceof AccessDeniedError || error instanceof InvalidInputError) {
      serverLog.log("warn", "cover.save_refused", { error: errorName(error) });
      return { ok: false, reason: "failed" };
    }
    throw error;
  }
}

const themeInput = z.object({ bookId: z.string().min(1).max(64), themeId: z.enum(themeIds) }).strict();

export type SaveCoverThemeResult = { readonly ok: true } | { readonly ok: false; readonly reason: "signed_out" | "failed" };

/**
 * Save the book's theme (SS-200) through `setBookTheme` (`book.update`), the
 * same people as the words. Only the theme's ID is stored.
 */
export async function saveCoverThemeAction(input: unknown): Promise<SaveCoverThemeResult> {
  const parsed = themeInput.safeParse(input);
  if (!parsed.success) return { ok: false, reason: "failed" };
  const actor = (await currentChild()) ?? (await currentParent());
  if (!actor) return { ok: false, reason: "signed_out" };
  const { db } = await getBindings();
  try {
    await setBookTheme({ db, actor }, parsed.data.bookId, parsed.data.themeId);
    return { ok: true };
  } catch (error) {
    if (error instanceof AccessDeniedError || error instanceof InvalidInputError) {
      serverLog.log("warn", "cover.theme_save_refused", { error: errorName(error) });
      return { ok: false, reason: "failed" };
    }
    throw error;
  }
}
