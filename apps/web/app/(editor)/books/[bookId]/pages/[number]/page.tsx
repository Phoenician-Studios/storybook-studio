import { isStoryPageCount, type TrimId } from "@storybook-studio/book-layout";
import {
  AccessDeniedError,
  getChildProfile,
  getPageAbilities,
  getStoryPlan,
  getTurn,
  listBookPeople,
  listCharacters,
  listPaperDrawings,
  paperDrawingUploadOpen,
  listPages,
  maxCharactersPerFamily,
  listTurnCandidates,
  listSuggestions,
  getPageDraftState,
  type AccessContext,
  type MediaContext,
  type PageView,
} from "@storybook-studio/db/access";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { AiDemoNotice } from "@/components/ai/AiDemoNotice";
import { BookPageEditor, type BookPageView } from "@/components/editor/BookPageEditor";
import { BookPresence } from "@/components/editor/BookPresence";
import type { EditorMode } from "@/components/editor/PageEditor";
import { PageHistory } from "@/components/editor/PageHistory";
import { PageSuggestions } from "@/components/editor/PageSuggestions";
import { editorFrameClass } from "@/components/editor/wordHelpers";
import { TurnPanel } from "@/components/editor/TurnPanel";
import { aiDemoModeOn } from "@/lib/ai/server";
import { currentChild, currentParent } from "@/lib/auth";
import { getBindings } from "@/lib/bindings";
import { loadPagePictureView } from "@/lib/aiVersions/view";
import { loadPictureHelpersView } from "@/lib/magicPolish/view";
import { imageModerationDemoOn } from "@/lib/moderation/server";
import { loadPageHistory } from "@/lib/editor/versionView";
import { pageIdeasLabel } from "@/lib/pageIdeas/view";
import { pageNote, planToOutline } from "@/lib/planner/outline";
import { plannerPlanFrom } from "@/lib/planner/plans";
import { loadPageDraftView } from "@/lib/pageDraft/view";
import { loadParentWritingHelpView } from "@/lib/parentWritingHelp/view";
import { paperDrawingUploadsOpen } from "@/lib/paperDrawing/server";
import { loadStoryCoachView } from "@/lib/storyCoach/view";
import { canStartDraft } from "@/lib/storyDraft/start";
import { storyDraftLabel } from "@/lib/storyDraft/view";
import { storylinesLabel } from "@/lib/storylines/view";
import { loadScribeView, loadVoiceTypingView } from "@/lib/voice/view";
import { loadWordToolsView } from "@/lib/wordHelper/view";

export const metadata: Metadata = { title: "My book" };

// Per request: it depends on the session.
export const dynamic = "force-dynamic";

/** Until a book has a print format (SS-91 and checkout), pages are laid out for the flagship hardcover. */
const DEFAULT_TRIM: TrimId = "hardcover_8_5x8_5";

async function loadCharacters(ctx: AccessContext, media: MediaContext, bookId: string) {
  return (await listCharacters(ctx, media, bookId)).map(({ id, imageUrl, canRemove }) => ({ id, imageUrl, canRemove }));
}

/**
 * The book's photos of paper drawings (no URL until image moderation passes a picture), and whether
 * new ones are open for this family: the book's family decides, never a co-author's own (code-review, PR #88).
 */
async function loadPaperDrawings(ctx: AccessContext, media: MediaContext, bookId: string, pageId: string) {
  const [drawings, enabled] = await Promise.all([
    listPaperDrawings(ctx, media, bookId),
    paperDrawingUploadOpen(ctx, pageId, paperDrawingUploadsOpen),
  ]);
  const initial = drawings.map((d) => ({
    id: d.id,
    original: { url: d.original.url },
    cleaned: d.cleaned ? { url: d.cleaned.url } : null,
    canRemove: d.canRemove,
  }));
  return { initial, enabled };
}

/**
 * Story Coach (SS-77): only for someone who writes here, at AI level Light or Full. Then the word
 * helper and "Hear my page" (SS-78): for the same person and level, so they wait for the coach (a
 * refused AI-level read isn't asked for, and audited, twice), and only while each is switched on.
 */
async function loadCoachAndWordTools(ctx: AccessContext, pageId: string, canWrite: boolean) {
  const storyCoach = await loadStoryCoachView(ctx, pageId, canWrite);
  return { storyCoach, wordTools: storyCoach ? await loadWordToolsView(ctx, pageId, canWrite) : {} };
}

// One page of a book (SS-70), by its number in the book (1-based). The actor
// is the verified session (the kid-mode child first, else the parent). The
// pages are read as the book (`book.read`), the picture state through
// `loadPagePictureView` (AI versions and signed URLs, each authorized), the
// page's earlier versions when `?history=1` opens them (SS-76,
// `loadPageHistory`), the family's characters (SS-75, `listCharacters`) for
// those who may use them, Magic Polish (SS-84) and page
// pictures (SS-237, both `loadPictureHelpersView`) for those who may change the picture at AI level Full, Story Coach (SS-77, `loadStoryCoachView`) for
// those who write here at AI level Light or Full, the word helper and
// "Hear my page" (SS-78, `loadWordToolsView`) for the same people while each
// is switched on, parent-mode writing help
// (SS-80, `loadParentWritingHelpView`) for the family's parent on their
// parent-mode book (never a child), a draft of the page (SS-235, SS-240,
// `loadPageDraftView`) for those who write here at AI level Full, who else is in the book and on which page
// (SS-122, `listBookPeople`; never in a staff view, which doesn't join the
// book's room), and saving goes through the page server actions (`page.update`). Someone else's book, a missing book and a page number out
// of range all show "not found".
export default async function BookPage({
  params,
  searchParams,
}: {
  params: Promise<{ bookId: string; number: string }>;
  searchParams?: Promise<{ suggestion?: string; turn?: string; history?: string; restored?: string }>;
}) {
  const { bookId, number } = await params;
  const query = (await searchParams) ?? {};
  const actor = (await currentChild()) ?? (await currentParent());
  if (!actor) redirect("/kids");
  const position = Number(number) - 1;
  if (!Number.isInteger(position) || position < 0) notFound();

  const { db, media } = await getBindings();
  const ctx: AccessContext = { db, actor };
  let pages: PageView[];
  try {
    pages = await listPages(ctx, bookId);
  } catch (error) {
    if (error instanceof AccessDeniedError) notFound();
    throw error;
  }
  // The book's menu offers "Pages" before there are any (SS-243): say where they come from.
  if (pages.length === 0 && position === 0) {
    return (
      <main className="min-h-screen bg-paper-kid py-6 font-body text-ink">
        <div className="mx-auto max-w-6xl px-4 sm:px-8">
          <div className="flex flex-col items-start gap-4 rounded-[28px] bg-white p-6">
            <h1 className="font-story text-[26px] font-semibold">No pages yet</h1>
            <p className="text-lg">Your story plan makes the pages. Finish the plan, then come back here to write and draw.</p>
            <Link
              href={`/books/${encodeURIComponent(bookId)}/plan`}
              className="inline-flex min-h-14 items-center rounded-2xl bg-teal px-6 text-lg font-bold text-white focus-visible:outline-4 focus-visible:outline-offset-3 focus-visible:outline-marigold"
            >
              Go to the plan
            </Link>
          </div>
        </div>
      </main>
    );
  }
  const page = pages.find((p) => p.position === position);
  if (!page) notFound();

  // The page's picture as the book shows it (SS-86): the child's original,
  // and the AI version chosen for the book, if any, which the editor shows
  // over the drawing with its label and the one-tap "Keep my drawing".
  // Version history (SS-76) loads only when opened: its earlier drawings each need a signed URL.
  const historyOpen = query.history === "1";
  // Presence (SS-122): names for the person IDs the book's room sends. A staff view (SS-190) never joins a room.
  const [picture, abilities, suggestions, turn, candidates, history, presenceNames, drafted] = await Promise.all([
    loadPagePictureView(ctx, media, page.id),
    getPageAbilities(ctx, page.id),
    listSuggestions(ctx, page.id),
    getTurn(ctx, bookId),
    listTurnCandidates(ctx, bookId),
    historyOpen ? loadPageHistory(ctx, media, page.id) : Promise.resolve(null),
    actor.staffView ? Promise.resolve(null) : listBookPeople(ctx, bookId),
    // Whether AI drafted words that went onto this page (SS-247), to label them, and whether they can be undone (SS-248).
    page.text.trim() === "" ? null : getPageDraftState(ctx, page.id),
  ]);
  const savedPictureUrl = picture.originalImageUrl ?? undefined;
  // The rest depends on what this person may do here, not on each other, so it loads together (SS-236).
  const [characters, paperDrawings, { storyCoach, wordTools }, writingHelp, pageDraft, voiceTyping, scribe, { magicPolish, pagePictures }, plan, childProfile] =
    await Promise.all([
      // The family's character library (SS-75), only for those who may use it and draw here.
      abilities.characters && abilities.illustrate ? loadCharacters(ctx, media, bookId) : null,
      // Photos of paper drawings (SS-74), for whoever may change the picture.
      abilities.illustrate ? loadPaperDrawings(ctx, media, bookId, page.id) : null,
      loadCoachAndWordTools(ctx, page.id, abilities.write),
      // Parent-mode writing help (SS-80): only the family's parent, in a parent session, on a parent-mode book.
      loadParentWritingHelpView(ctx, page.id, abilities.write),
      // A draft of this page (SS-235, SS-240): for whoever writes here, at AI level Full.
      loadPageDraftView(ctx, bookId, page.id, abilities.write),
      // Voice typing (SS-72): for someone who may dictate here, while it is on for the book's family.
      loadVoiceTypingView(ctx, page.id, abilities.dictate && abilities.write),
      // Scribe mode (SS-72): the family's parent on a co-authored book, writing for a child.
      loadScribeView(ctx, page.id, abilities.write),
      // Magic Polish (SS-84) and page pictures (SS-237): for someone who may change the picture, at AI
      // level Full while each is switched on for the family. A page with no drawing, or no words, yet waits for them.
      loadPictureHelpersView(ctx, page.id, abilities.illustrate),
      getStoryPlan(ctx, bookId),
      actor.kind === "child" ? getChildProfile(ctx, actor.childProfileId) : null,
    ]);
  const shownVersion = picture.versions.find((v) => v.id === picture.shownVersionId);
  // AI demo mode (SS-199, owner decision 2026-12-20): on dev or staging with an unsigned AI vendor on
  // the demo list, a page that offers an AI feature says "Demo: synthetic data only". So does a page
  // where pictures are saved while image moderation is a demo vendor: drawings and photos are checked
  // whatever the AI level (Codex, PR #107). Never in production.
  const offersAi =
    storyCoach !== undefined ||
    wordTools.wordHelper !== undefined ||
    wordTools.readBack !== undefined ||
    writingHelp !== undefined ||
    pageDraft !== undefined ||
    magicPolish !== undefined ||
    pagePictures !== undefined ||
    picture.versions.length > 0;
  const demoNotice = (offersAi && (await aiDemoModeOn())) || (abilities.illustrate && (await imageModerationDemoOn()));

  const pageNumbers = Object.fromEntries(pages.map((p) => [p.id, p.position + 1]));

  // The note keeps a parent template's prompts (SS-69) even if the book later leaves parent mode.
  const outlinePage =
    plan?.pageCount != null && isStoryPageCount(plan.pageCount) && plan.pageCount === pages.length
      ? planToOutline(plannerPlanFrom(plan, true), plan.pageCount)[position]
      : undefined;
  // AI page ideas the author chose (SS-234), next to their own card or in place of our prompt.
  const { note, idea } = outlinePage ? pageNote(outlinePage, plan?.pageIdeas?.chosen) : { note: null, idea: null };

  // AI can write the empty pages (SS-247): the same helper, people and AI level as a draft of this page.
  const canFill =
    pageDraft !== undefined &&
    page.text.trim() === "" &&
    plan?.pageCount != null &&
    isStoryPageCount(plan.pageCount) &&
    plan.pageCount === pages.length &&
    canStartDraft(plannerPlanFrom(plan, true), plan.pageCount, plan.pageIdeas?.chosen);

  // Layers are for Explorer mode (9 to 12) and for grown-ups (product plan §2).
  let mode: EditorMode = "explorer";
  // "Made by Mia" in the Magic Polish picker: the signed-in child's nickname, else "you".
  let madeBy = "you";
  if (childProfile) {
    mode = childProfile.ageBand === "5-8" ? "junior" : "explorer";
    madeBy = childProfile.nickname;
  }

  const view: BookPageView = {
    bookId,
    pageId: page.id,
    number: position + 1,
    pageCount: pages.length,
    layout: page.layout,
    text: page.text,
    savedPictureUrl,
    canWrite: abilities.write,
    canDraw: abilities.illustrate,
    characters: characters ? { initial: characters, limit: maxCharactersPerFamily } : undefined,
    paperDrawings: paperDrawings ?? undefined,
    aiPicture: shownVersion ? { imageUrl: shownVersion.imageUrl, label: shownVersion.label } : undefined,
    note: note ?? undefined,
    noteLabel: outlinePage?.ai ? storylinesLabel() : undefined,
    idea: idea === null ? undefined : { text: idea, label: pageIdeasLabel() },
    magicPolish: magicPolish ? { ...magicPolish, picture, madeBy } : undefined,
    pagePictures: pagePictures ? { ...pagePictures, picture, madeBy } : undefined,
    storyCoach,
    wordHelper: wordTools.wordHelper,
    readBack: wordTools.readBack,
    writingHelp,
    pageDraft,
    emptyPages: canFill ? { label: storyDraftLabel() } : undefined,
    draftedLabel: drafted?.drafted ? storyDraftLabel() : undefined,
    canUndoDraft: abilities.write && drafted?.canUndo === true,
    voiceTyping,
    scribe: scribe ?? undefined,
  };

  return (
    <main className="min-h-screen bg-paper-kid py-6 font-body text-ink">
      <div className={editorFrameClass(view)}>
        <h1 className="sr-only">
          Page {position + 1} of {pages.length}
        </h1>
        {demoNotice ? <AiDemoNotice /> : null}
        {presenceNames ? <BookPresence pageId={page.id} names={presenceNames} pageNumbers={pageNumbers} /> : null}
        <TurnPanel
          bookId={bookId}
          number={position + 1}
          pageCount={pages.length}
          turn={turn}
          candidates={candidates}
          canPass={abilities.passTurn}
          outcome={typeof query.turn === "string" ? query.turn : undefined}
        />
        <BookPageEditor
          trim={DEFAULT_TRIM}
          mode={mode}
          page={view}
        >
          <PageSuggestions
            bookId={bookId}
            pageId={page.id}
            number={position + 1}
            suggestions={suggestions}
            canSuggest={abilities.suggest}
            canDecide={abilities.decideSuggestions}
            canTakeWords={abilities.decideSuggestions && abilities.write}
            outcome={typeof query.suggestion === "string" ? query.suggestion : undefined}
          />
          <PageHistory
            bookId={bookId}
            pageId={page.id}
            number={position + 1}
            versions={history}
            outcome={typeof query.restored === "string" ? query.restored : undefined}
          />
        </BookPageEditor>
      </div>
    </main>
  );
}
