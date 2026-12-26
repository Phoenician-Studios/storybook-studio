import { layoutHasPicture, layoutIds, type LayoutId } from "@storybook-studio/book-layout";
import { and, asc, eq, inArray, isNotNull, ne } from "drizzle-orm";
import { aiVersion, asset, page, storyPlan } from "../schema";
import type { AccessContext } from "./context";
import { versionIsCurrent } from "./currentVersion";
import type { MediaBucket } from "./media/context";
import { maxUploadBytes, uploadContentTypes } from "./media/issue";
import { displayableModerationStatuses } from "./media/moderation";
import { planSubject, type PlanSubject } from "./storyPlans";

// What a page picture is made from (SS-237), read when the job runs: the
// page's own words and layout, who and where the story is about from its plan,
// and a picture the book already shows, so the characters match. Internal:
// `startMagicPolishRun` authorizes the request's page first, and everything
// here belongs to that page's book.

export interface PagePictureInputs {
  readonly text: string;
  readonly layout: LayoutId;
  /** Null when the book has no plan. */
  readonly subject: PlanSubject | null;
  readonly reference: { readonly bytes: Uint8Array; readonly contentType: (typeof uploadContentTypes)[number] } | null;
}

export async function loadPagePictureInputs(ctx: AccessContext, bucket: MediaBucket, at: { readonly pageId: string; readonly bookId: string; readonly familyId: string }): Promise<PagePictureInputs | null> {
  const [[row], [plan], [earlier]] = await ctx.db.batch([
    ctx.db.select({ text: page.text, layout: page.layout }).from(page).where(eq(page.id, at.pageId)),
    ctx.db.select({ structure: storyPlan.structure, answers: storyPlan.answers }).from(storyPlan).where(eq(storyPlan.bookId, at.bookId)),
    // The first page that shows one, so every page matches the same picture.
    ctx.db
      .select({ r2Key: asset.r2Key, contentType: asset.contentType, byteSize: asset.byteSize })
      .from(aiVersion)
      .innerJoin(page, eq(page.id, aiVersion.pageId))
      .innerJoin(asset, eq(asset.id, aiVersion.assetId))
      .where(
        and(
          eq(page.bookId, at.bookId),
          ne(page.id, at.pageId),
          // A words-only page keeps its picture but shows none.
          inArray(page.layout, layoutIds.filter((l) => layoutHasPicture(l))),
          eq(aiVersion.familyId, at.familyId),
          eq(aiVersion.feature, "page_picture"),
          isNotNull(aiVersion.chosenAt),
          versionIsCurrent("ai_version", "page"),
          inArray(asset.moderationStatus, [...displayableModerationStatuses]),
        ),
      )
      .orderBy(asc(page.position))
      .limit(1),
  ]);
  if (!row) return null;
  return { text: row.text, layout: row.layout, subject: plan ? planSubject(plan.structure, plan.answers) : null, reference: earlier ? await readReference(bucket, earlier) : null };
}

/** The earlier picture's bytes, or null when its file can't be read: the page is then painted without it. */
async function readReference(bucket: MediaBucket, file: { readonly r2Key: string; readonly contentType: string; readonly byteSize: number | null }): Promise<PagePictureInputs["reference"]> {
  const contentType = uploadContentTypes.find((t) => t === file.contentType);
  if (contentType === undefined || (file.byteSize !== null && file.byteSize > maxUploadBytes)) return null;
  const object = await bucket.get(file.r2Key);
  if (object === null) return null;
  const bytes = new Uint8Array(await new Response(object.body).arrayBuffer());
  return bytes.byteLength === 0 || bytes.byteLength > maxUploadBytes ? null : { bytes, contentType };
}
