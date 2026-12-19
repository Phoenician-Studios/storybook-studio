import { can } from "@storybook-studio/policy";
import { and, eq, inArray, sql, type SQL } from "drizzle-orm";
import { z } from "zod";
import { aiUseLog, book, childProfile, contributor, page, voiceQuotaWindow } from "../schema";
import { aiQuotaWindowStart } from "./aiQuota";
import { authorize } from "./authorize";
import type { AccessContext } from "./context";
import { InvalidInputError } from "./errors";
import { loadPageResource } from "./loaders";

// Voice typing and scribe mode (SS-72, product plan §3.2).
//
// Voice typing: the browser records a few seconds of speech, the server
// sends it to the speech vendor's real-time recognition and hands the words
// back to the editor, which saves them like typed words (`updatePageText`).
// The audio and the words are never stored here: this module only checks
// who may dictate on a page (`page.dictate`: the people who may write it,
// with VPC and the family's `voice_input` consent) and logs that a speech
// model was used on the page (the per-book AI-use log, feature
// `voice_to_text`; never content, never counted towards the AI credit).
//
// Scribe mode: on a co-authored book the family's parent writes or dictates
// a page's words for a child on the book. The first words then credit that
// child, not the parent (`updatePageText` with `scribeFor`). Credits still
// can't be edited: a page whose words are already someone else's stays
// theirs until the parent reassigns it (`reassignPageCredit`).

/** What the speech endpoint needs once a dictation is allowed. IDs from D1, never from the caller. */
export interface DictationScope {
  readonly familyId: string;
  readonly bookId: string;
}

/**
 * Check that the actor may dictate on `pageId` (`page.dictate`), before any
 * audio is sent anywhere. A denial throws `AccessDeniedError` (audited).
 */
export async function authorizeDictation(ctx: AccessContext, pageId: string): Promise<DictationScope> {
  const resource = await loadPageResource(ctx.db, pageId);
  await authorize(ctx, "page.dictate", resource, { type: "page", id: pageId });
  if (resource === null) throw new Error("authorize() lets a missing page through");
  return { familyId: resource.book.family.familyId, bookId: resource.book.bookId };
}

const useSchema = z
  .object({
    pageId: z.string().min(1).max(64),
    provider: z.string().min(1).max(64).regex(/^[a-z0-9_-]+$/),
    model: z.string().min(1).max(128).regex(/^[A-Za-z0-9._:@/-]+$/),
    occurredAt: z.date().refine((d) => !Number.isNaN(d.getTime())),
  })
  .strict();

export interface NewDictation {
  readonly pageId: string;
  readonly provider: string;
  readonly model: string;
  readonly occurredAt: Date;
}

/**
 * Log one voice-typing call on a page in the per-book AI-use log (SS-72):
 * feature `voice_to_text`, the page, provider, model, time and who (a
 * parent, or which child). Never the audio or the words. Authorized as
 * `page.dictate` again, so a consent withdrawn mid-call refuses the log and
 * the endpoint withholds the words.
 */
export async function recordDictation(ctx: AccessContext, input: NewDictation): Promise<void> {
  const parsed = useSchema.safeParse(input);
  if (!parsed.success) throw new InvalidInputError(String(parsed.error.issues[0]?.path[0] ?? "input"));
  const { pageId, provider, model, occurredAt } = parsed.data;
  const resource = await loadPageResource(ctx.db, pageId);
  await authorize(ctx, "page.dictate", resource, { type: "page", id: pageId });
  if (resource === null) throw new Error("authorize() lets a missing page through");
  const child = ctx.actor.kind === "child" ? ctx.actor.childProfileId : null;
  await ctx.db.insert(aiUseLog).values({
    familyId: resource.book.family.familyId,
    bookId: resource.book.bookId,
    pageId,
    actorType: child === null ? "parent" : "child",
    childProfileId: child,
    feature: "voice_to_text",
    provider,
    model,
    occurredAt,
  });
}

/**
 * Voice typing's rate limits (SS-72): clips sent to the speech vendor per
 * one-minute window, per family and per child. Interim product limits (a
 * child dictating a page sends a few short clips); tune them with real use.
 * Not the AI helpers' quota: voice typing doesn't use theirs up.
 */
export const voiceQuotaLimits = { family: 30, child: 10 } as const;

/**
 * Count one clip against the page's family's window and, for a child, the
 * child's own (SS-72), before it is sent to the vendor. The same atomic
 * upserts as the AI quota (aiQuota.ts): allowed only if both fit, and a
 * refused clip gives back what it took. Authorized as `page.dictate`.
 */
export async function consumeDictationQuota(ctx: AccessContext, pageId: string, now: Date = new Date()): Promise<{ readonly allowed: boolean }> {
  const resource = await loadPageResource(ctx.db, pageId);
  await authorize(ctx, "page.dictate", resource, { type: "page", id: pageId });
  if (resource === null) throw new Error("authorize() lets a missing page through");
  const familyId = resource.book.family.familyId;
  const childProfileId = ctx.actor.kind === "child" ? ctx.actor.childProfileId : null;
  const windowStart = aiQuotaWindowStart(now);
  const take = (scope: "family" | "child", subjectId: string, limit: number) =>
    ctx.db
      .insert(voiceQuotaWindow)
      .values({ familyId, childProfileId: scope === "child" ? subjectId : null, scope, subjectId, windowStart, units: 1 })
      .onConflictDoUpdate({
        target: [voiceQuotaWindow.scope, voiceQuotaWindow.subjectId, voiceQuotaWindow.windowStart],
        set: { units: sql`${voiceQuotaWindow.units} + 1` },
        setWhere: sql`${voiceQuotaWindow.units} + 1 <= ${limit}`,
      })
      .returning({ units: voiceQuotaWindow.units });
  const giveBack = (scope: "family" | "child", subjectId: string) =>
    ctx.db
      .update(voiceQuotaWindow)
      .set({ units: sql`max(${voiceQuotaWindow.units} - 1, 0)` })
      .where(and(eq(voiceQuotaWindow.scope, scope), eq(voiceQuotaWindow.subjectId, subjectId), eq(voiceQuotaWindow.windowStart, windowStart)));

  if (childProfileId === null) {
    const [familyRows] = await ctx.db.batch([take("family", familyId, voiceQuotaLimits.family)]);
    return { allowed: familyRows.length > 0 };
  }
  const [familyRows, childRows] = await ctx.db.batch([take("family", familyId, voiceQuotaLimits.family), take("child", childProfileId, voiceQuotaLimits.child)]);
  const familyOk = familyRows.length > 0;
  const childOk = childRows.length > 0;
  if (familyOk && childOk) return { allowed: true };
  if (familyOk) await giveBack("family", familyId);
  if (childOk) await giveBack("child", childProfileId);
  return { allowed: false };
}

/** One child the parent can scribe for, by nickname (shown in the app only). */
export interface ScribeChild {
  readonly childProfileId: string;
  readonly nickname: string;
}

export interface ScribeOptions {
  /** False when scribe mode doesn't apply here: not the family's parent, not a co-authored book, or no child writes on it. */
  readonly available: boolean;
  /** The children on the book in a role that covers the words (writer or editor). */
  readonly children: readonly ScribeChild[];
  /**
   * The child the page's words are already credited to, if any. When the
   * page has words credited to someone else (a grown-up), scribing is
   * refused until the parent reassigns the page: `lockedToOther` is true.
   */
  readonly creditedChild: string | null;
  readonly lockedToOther: boolean;
}

const noScribe: ScribeOptions = { available: false, children: [], creditedChild: null, lockedToOther: false };

/** The children on `bookId` whose roles cover the words, with the contributor row that credits each. */
async function wordChildren(ctx: AccessContext, bookId: string) {
  return ctx.db
    .select({ contributorId: contributor.id, childProfileId: contributor.childProfileId, role: contributor.role, nickname: childProfile.nickname })
    .from(contributor)
    .innerJoin(childProfile, eq(childProfile.id, contributor.childProfileId))
    .where(and(eq(contributor.bookId, bookId), inArray(contributor.role, ["writer", "editor"])));
}

/** Who the page's words are credited to now, and whether it has words. */
async function pageWords(ctx: AccessContext, pageId: string) {
  const [row] = await ctx.db
    .select({ text: page.text, writerChild: contributor.childProfileId, writer: page.writerContributorId })
    .from(page)
    .leftJoin(contributor, eq(contributor.id, page.writerContributorId))
    .where(eq(page.id, pageId));
  return row;
}

/**
 * Whether the actor may scribe on `pageId`, and for whom (SS-72). Reading it
 * is `page.read`; `available` comes from `page.scribe` and the book's mode,
 * the same checks the save runs, so the editor and the server agree.
 */
export async function getScribeOptions(ctx: AccessContext, pageId: string): Promise<ScribeOptions> {
  const resource = await loadPageResource(ctx.db, pageId);
  await authorize(ctx, "page.read", resource, { type: "page", id: pageId });
  if (resource === null) throw new Error("authorize() lets a missing page through");
  if (!can(ctx.actor, "page.scribe", resource)) return noScribe;
  const [row] = await ctx.db.select({ mode: book.mode }).from(book).where(eq(book.id, resource.book.bookId));
  if (row?.mode !== "co") return noScribe;
  const seen = new Map<string, ScribeChild>();
  for (const c of await wordChildren(ctx, resource.book.bookId)) {
    if (c.childProfileId !== null && !seen.has(c.childProfileId)) seen.set(c.childProfileId, { childProfileId: c.childProfileId, nickname: c.nickname });
  }
  if (seen.size === 0) return noScribe;
  const words = await pageWords(ctx, pageId);
  const hasWords = words !== undefined && words.text.trim() !== "";
  const creditedChild = words?.writerChild ?? null;
  const lockedToOther = hasWords && words.writer !== null && creditedChild === null;
  return { available: true, children: [...seen.values()], creditedChild, lockedToOther };
}

/**
 * The credit for words a parent scribes for `childProfileId` on a page
 * (internal, `updatePageText`). Authorized as `page.scribe`; then the book
 * must be co-authored (`InvalidInputError("bookMode")`), the child must be on
 * it as a writer or editor (`InvalidInputError("scribeFor")`), and the
 * page's words, if any, must not be credited to someone else
 * (`InvalidInputError("credit")`: reassign the page first). Returns the
 * child's contributor row, used like `creditFor`'s.
 */
export async function scribeCreditFor(
  ctx: AccessContext,
  resource: NonNullable<Awaited<ReturnType<typeof loadPageResource>>>,
  childProfileId: string,
): Promise<{ readonly contributorId: SQL; readonly addParent: null }> {
  await authorize(ctx, "page.scribe", resource, { type: "page", id: resource.pageId });
  const [row] = await ctx.db.select({ mode: book.mode }).from(book).where(eq(book.id, resource.book.bookId));
  if (row?.mode !== "co") throw new InvalidInputError("bookMode");
  const rows = (await wordChildren(ctx, resource.book.bookId)).filter((c) => c.childProfileId === childProfileId);
  const target = rows.find((c) => c.role === "writer") ?? rows[0];
  if (target === undefined) throw new InvalidInputError("scribeFor");
  const words = await pageWords(ctx, resource.pageId);
  if (words !== undefined && words.text.trim() !== "" && words.writer !== null && words.writerChild !== childProfileId) {
    throw new InvalidInputError("credit");
  }
  return { contributorId: sql`${target.contributorId}`, addParent: null };
}
