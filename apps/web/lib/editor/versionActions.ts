"use server";

import { AccessDeniedError, InvalidInputError, keepPageVersion, restorePageVersion } from "@storybook-studio/db/access";
import type { Actor } from "@storybook-studio/policy";
import { z } from "zod";
import { currentChild, currentParent } from "@/lib/auth";
import { getBindings } from "@/lib/bindings";
import { errorName, serverLog } from "@/lib/log";

// Page version history (SS-76): put an earlier version of a page back. The
// actor is the verified session (the kid-mode child first, else the parent),
// never the request; the data-access layer checks each part it changes
// (`page.write`, `page.illustrate`, `page.update`) and saves the page first,
// so a restore can be undone. Refusals come back as one generic outcome; only
// the error name is logged.

const restoreInput = z.object({ pageId: z.string().min(1).max(64), versionId: z.string().min(1).max(64) }).strict();

const keepInput = z.object({ pageId: z.string().min(1).max(64) }).strict();

export type KeepVersionResult = { readonly ok: boolean };

/** Save the page as it is now, before a new version of its words takes their place (SS-238). */
export async function keepPageVersionAction(input: unknown): Promise<KeepVersionResult> {
  const parsed = keepInput.safeParse(input);
  if (!parsed.success) return { ok: false };
  const actor: Actor | null = (await currentChild()) ?? (await currentParent());
  if (!actor) return { ok: false };
  const { db } = await getBindings();
  try {
    await keepPageVersion({ db, actor }, parsed.data.pageId);
    return { ok: true };
  } catch (error) {
    if (!(error instanceof AccessDeniedError)) throw error;
    serverLog.log("warn", "page.keep_refused", { error: errorName(error) });
    return { ok: false };
  }
}

export type RestoreVersionResult =
  | { readonly ok: true; readonly personalInfo: boolean }
  | { readonly ok: false; readonly reason: "signed_out" | "changed" | "failed" };

/** Restore one version of a page. `changed`: the page changed meanwhile, or already looks like that. */
export async function restorePageVersionAction(input: unknown): Promise<RestoreVersionResult> {
  const parsed = restoreInput.safeParse(input);
  if (!parsed.success) return { ok: false, reason: "failed" };
  const actor: Actor | null = (await currentChild()) ?? (await currentParent());
  if (!actor) return { ok: false, reason: "signed_out" };
  const { db } = await getBindings();
  try {
    const restored = await restorePageVersion({ db, actor }, parsed.data.pageId, parsed.data.versionId);
    return { ok: true, personalInfo: restored.textCheck.personalInfo };
  } catch (error) {
    if (error instanceof AccessDeniedError || error instanceof InvalidInputError) {
      serverLog.log("warn", "page.restore_refused", { error: errorName(error) });
      const changed = error instanceof InvalidInputError && (error.field === "page_changed" || error.field === "nothing_to_restore");
      return { ok: false, reason: changed ? "changed" : "failed" };
    }
    throw error;
  }
}
