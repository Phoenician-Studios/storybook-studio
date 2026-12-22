"use server";

import {
  AccessDeniedError,
  BookNeedsReviewError,
  createShareLink,
  InvalidInputError,
  NotedPicturesNotSeenError,
  revokeShareLink,
  ShareLinkLimitError,
  ShareLinkUnavailableError,
  spendGrownUpUnlock,
} from "@storybook-studio/db/access";
import { revalidatePath } from "next/cache";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { z } from "zod";
import { currentParent, getParentAuth } from "@/lib/auth";
import { getBindings } from "@/lib/bindings";
import { bookSharePathFor, withQueryParam } from "@/lib/grownUp/paths";
import { errorName, serverLog } from "@/lib/log";
import { releasePictureOptions } from "@/lib/moderation/server";
import { shareLinksOpenFor } from "./open";
import type { CreateShareLinkState, ShareLinkProblem } from "./types";

// The parent's server actions for family share links (SS-103,
// docs/share-links.md). The actor always comes from the verified session. The
// data-access functions check the policy (own family, PIN, VPC, the
// share_links consent), the release check and the noted pictures again, and
// write the audit row.
//
// The new link goes back to the page in the action's result and nowhere else:
// never in a redirect, a cookie or a log line. We keep only its hash, so it
// can't be shown twice.

const opaqueId = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/);
const field = (formData: FormData, name: string) => {
  const value = formData.get(name);
  return typeof value === "string" ? value : "";
};
const problem = (reason: ShareLinkProblem): CreateShareLinkState => ({ kind: "problem", reason });

/**
 * Each link needs its own PIN entry (interim legal positions, SS-53). Spends
 * the one that opened the gate, before the link is made, so two tabs can't
 * make two links with it. False, and no link, when it was already spent.
 */
async function spendPin(): Promise<boolean> {
  const { auth, db } = await getParentAuth();
  return spendGrownUpUnlock(auth, db, await headers());
}

/** "Make a link" (`book.createShareLink`). For `useActionState`: the result carries the link once. */
export async function createShareLinkAction(_previous: CreateShareLinkState, formData: FormData): Promise<CreateShareLinkState> {
  const parent = await currentParent();
  if (!parent) redirect("/sign-in");
  const bookId = field(formData, "bookId");
  const path = bookSharePathFor(bookId);
  if (path === null || !(await shareLinksOpenFor(parent.familyId))) return problem("unavailable");
  if (field(formData, "ownWork") !== "yes") return problem("own_work");
  const seenNotedPictures = formData.getAll("notedPicture").filter((v): v is string => opaqueId.safeParse(v).success);

  const { db } = await getBindings();
  const access = { db, actor: parent };
  try {
    if (!(await spendPin())) return problem("pin");
    // The page goes back to the PIN step, whether or not the link is made.
    revalidatePath(path);
    const pictures = await releasePictureOptions(access, parent.familyId, bookId);
    const link = await createShareLink(access, bookId, { ...pictures, ownWorkAttested: true, seenNotedPictures });
    serverLog.log("info", "share_link.created");
    return { kind: "made", path: link.path, expiresOn: link.expiresAt.toISOString() };
  } catch (error) {
    if (error instanceof ShareLinkLimitError) return problem("limit");
    if (error instanceof NotedPicturesNotSeenError) return problem("pictures");
    if (error instanceof BookNeedsReviewError || error instanceof ShareLinkUnavailableError || error instanceof InvalidInputError) return problem("unavailable");
    if (error instanceof AccessDeniedError) {
      serverLog.log("warn", "share_link.create_denied", { reason: error.reason });
      if (error.reason === "grown_up_pin_required") return problem("pin");
      return problem(error.reason === "consent_required" ? "consent" : "unavailable");
    }
    serverLog.log("error", "share_link.create_failed", { error: errorName(error) });
    return problem("failed");
  }
}

/** "Turn off" (`book.revokeShareLink`): always open to the family's parent, with no PIN, whatever the flag or the consent says. */
export async function revokeShareLinkAction(formData: FormData): Promise<void> {
  const parent = await currentParent();
  if (!parent) redirect("/sign-in");
  const bookId = field(formData, "bookId");
  const linkId = opaqueId.safeParse(field(formData, "linkId"));
  const path = bookSharePathFor(bookId);
  if (path === null || !linkId.success) redirect("/family");
  const { db } = await getBindings();
  let outcome: "off" | "failed" | "not_found";
  try {
    await revokeShareLink({ db, actor: parent }, bookId, linkId.data);
    serverLog.log("info", "share_link.revoked");
    outcome = "off";
  } catch (error) {
    outcome = error instanceof AccessDeniedError ? "not_found" : "failed";
    serverLog.log(outcome === "failed" ? "error" : "warn", "share_link.revoke_failed", { error: errorName(error) });
  }
  if (outcome === "not_found") redirect("/family");
  redirect(withQueryParam(path, outcome === "off" ? "off" : "offError", "1"));
}
