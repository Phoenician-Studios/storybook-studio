import { layoutHasPicture } from "@storybook-studio/book-layout";
import { eq } from "drizzle-orm";
import { z } from "zod";
import { page } from "../schema";
import { aiLevelOnPage } from "./aiAccess";
import { authorize } from "./authorize";
import type { AccessContext } from "./context";
import { InvalidInputError } from "./errors";
import { loadPageResource } from "./loaders";
import { openImageRequest, type MagicPolishRequestView } from "./magicPolish";

// Asking for a page picture (SS-237, owner decision 2026-12-26): AI makes
// storybook pictures from the words already on one page. The request names
// only the page: there is no prompt to type and no whole-book request. The
// ai-jobs queue runs it like a Magic Polish request (src/access/magicPolish.ts).

const requestSchema = z.object({ pageId: z.string().min(1).max(64) }).strict();

/**
 * Ask for pictures of the page's words. Authorized as `magicPolish.request`:
 * whoever may change the page's picture, with VPC and ai_features consent.
 * Only while the AI level that applies on the page is Full. Refused with
 * `InvalidInputError("text")` on a page with no words yet, and
 * `InvalidInputError("layout")` on a words-only page. At most one open
 * request per page: asking again returns it (`created: false`). The caller
 * enqueues `requestId` when `created`.
 */
export async function requestPagePicture(
  ctx: AccessContext,
  input: { readonly pageId: string },
  now: Date = new Date(),
): Promise<{ readonly request: MagicPolishRequestView; readonly created: boolean }> {
  const parsed = requestSchema.safeParse(input);
  if (!parsed.success) throw new InvalidInputError("pageId");
  const { pageId } = parsed.data;
  const resource = await loadPageResource(ctx.db, pageId);
  await authorize(ctx, "magicPolish.request", resource, { type: "page", id: pageId });
  if (resource === null) throw new Error("authorize() lets a missing page through");

  // The job checks the level again when it runs.
  const level = await aiLevelOnPage(ctx.db, resource, ctx.actor.kind === "child" ? ctx.actor.childProfileId : null);
  if (level.aiLevel !== "full") throw new InvalidInputError("aiLevel");
  const [row] = await ctx.db.select({ text: page.text, layout: page.layout, drawing: page.drawingAssetId }).from(page).where(eq(page.id, pageId));
  if (!row) throw new Error("Page disappeared after authorization");
  if (!layoutHasPicture(row.layout)) throw new InvalidInputError("layout");
  if (row.text.trim() === "") throw new InvalidInputError("text");
  // `style` is Magic Polish's slider; a page picture has one look.
  return openImageRequest(ctx, { resource, pageId, feature: "page_picture", style: "storybook", sourceAssetId: row.drawing }, now);
}
