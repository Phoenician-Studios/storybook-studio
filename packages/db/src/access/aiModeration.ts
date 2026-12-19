import { z } from "zod";
import { aiHelperFeatures, moderationCategories, moderationFlag } from "../schema";
import { authorize } from "./authorize";
import type { AccessContext } from "./context";
import { InvalidInputError } from "./errors";
import { loadPageResource } from "./loaders";

// Moderation flags on AI output (SS-159): the AI client writes one when its
// moderator drops an output, before it returns the safe fallback. The admin
// review queue (SS-110) reads them.
//
// The row holds the category, the AI feature, the page (with its book and
// family, from D1) and the time. Never the output, the child's input or the
// words that matched: the output was dropped and is kept nowhere. A reviewer
// who needs context reads the page itself (staff may read a book while it
// has an open flag, `underStaffReview`).
//
// Retention (packages/policy retention.ts, `moderation_flags`): 12 months
// after the flag is resolved, by the retention job (SS-115). The row goes
// with its page, its book and its family by foreign-key cascade.

const opaqueId = z.string().min(1).max(64);

const inputSchema = z
  .object({
    pageId: opaqueId,
    feature: z.enum(aiHelperFeatures),
    category: z.enum(moderationCategories),
    flaggedAt: z.date().refine((d) => !Number.isNaN(d.getTime())),
  })
  .strict();

export interface NewAiModerationFlag {
  readonly pageId: string;
  readonly feature: (typeof aiHelperFeatures)[number];
  readonly category: (typeof moderationCategories)[number];
  readonly flaggedAt: Date;
}

/**
 * Record a moderation flag on AI output for `pageId` (SS-159). Authorized as
 * `aiModeration.flag` on the page: the same people as `aiUse.record`. A
 * denial throws `AccessDeniedError` (and is audited); the AI client then
 * withholds the output.
 */
export async function recordAiModerationFlag(ctx: AccessContext, input: NewAiModerationFlag): Promise<void> {
  const parsed = inputSchema.safeParse(input);
  if (!parsed.success) throw new InvalidInputError(String(parsed.error.issues[0]?.path[0] ?? "input"));
  const { pageId, feature, category, flaggedAt } = parsed.data;

  const resource = await loadPageResource(ctx.db, pageId);
  await authorize(ctx, "aiModeration.flag", resource, { type: "page", id: pageId });
  if (resource === null) throw new Error("authorize() lets a missing page through");

  await ctx.db.insert(moderationFlag).values({
    familyId: resource.book.family.familyId,
    bookId: resource.book.bookId,
    pageId,
    source: "ai_output",
    category,
    aiFeature: feature,
    createdAt: flaggedAt,
  });
}
