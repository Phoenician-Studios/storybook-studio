"use client";

import type { LayoutId, TrimId } from "@storybook-studio/book-layout";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { AiHelperLabel } from "@/components/ai/AiHelperLabel";
import type { AiLabelView, PagePictureView } from "@/components/ai/types";
import { chooseAiVersionAction, keepOriginalDrawingAction } from "@/lib/aiVersions/actions";
import { noteActionError } from "@/lib/outdatedPage";
import { listCharactersAction, removeCharacterAction, startCharacterSaveAction } from "@/lib/editor/characterActions";
import type { CharacterTile } from "@/lib/editor/characterTypes";
import { listPaperDrawingsAction, processPaperDrawingAction, removePaperDrawingAction, startPaperDrawingUploadAction } from "@/lib/editor/paperDrawingActions";
import type { PaperDrawingTile } from "@/lib/editor/paperDrawingTypes";
import { setPageDrawingAction, startDrawingUploadAction } from "@/lib/editor/drawingActions";
import { savePageLayoutAction, savePageTextAction } from "@/lib/editor/pageActions";
import { askParentWritingHelpAction } from "@/lib/parentWritingHelp/actions";
import { askPageDraftAction, keepPageDraftAction } from "@/lib/pageDraft/actions";
import { askStoryCoachAction } from "@/lib/storyCoach/actions";
import { undoStoryDraftAction, writeStoryDraftAction } from "@/lib/storyDraft/actions";
import { magicPolishStatusAction, requestMagicPolishAction, type MagicPolishStatus } from "@/lib/magicPolish/actions";
import { pagePictureStatusAction, requestPagePictureAction } from "@/lib/pagePicture/actions";
import { useSaveReporter, useSaveState } from "@/lib/editor/saveState";
import { SaveBar } from "@/components/ui/SaveBar";
import { appendPageWords, flushPendingSaves, registerPendingSave, pageWordsFit, setPageWords, swapPageWord } from "@/lib/editor/pendingSaves";
import { acceptWordSuggestionAction, askWordHelperAction } from "@/lib/wordHelper/actions";
import { putPng, saveDrawingPng } from "@/lib/editor/saveDrawing";
import { DraftedWords } from "./DraftedWords";
import { PageEditor, type EditorMode, type SaveTextResult } from "./PageEditor";
import { MagicPolishPanel, type MagicPolishActions } from "./MagicPolishPanel";
import { PageDraftPanel } from "./PageDraftPanel";
import { PageJump } from "./PageJump";
import { PagePicturePanel, type PagePictureActions } from "./PagePicturePanel";
import { ParentWritingHelpPanel } from "./ParentWritingHelpPanel";
import { hasWordHelpers } from "./wordHelpers";
import { postReadBack, ReadBackButton } from "./ReadBackButton";
import { WordHelperPanel } from "./WordHelperPanel";
import { creditAfterSave, scribeChoices, type ScribeCredit } from "@/lib/voice/scribe";
import { ScribePanel, type ScribeChoice } from "./ScribePanel";
import { StoryCoachPanel } from "./StoryCoachPanel";
import { useDraftedWords } from "./useDraftedWords";
import { WriteEmptyPages } from "./WriteEmptyPages";
import { postVoiceClip, VoiceTypingPanel } from "./VoiceTypingPanel";
import { loadAsObjectUrl, useCharacterLibrary, type LibraryActions } from "./useCharacterLibrary";
import { putPhoto, usePaperDrawings, type PaperActions } from "./usePaperDrawings";


export interface BookPageView {
  readonly bookId: string;
  readonly pageId: string;
  /** 1-based, as the child sees it. */
  readonly number: number;
  readonly pageCount: number;
  readonly layout: LayoutId;
  readonly text: string;
  readonly savedPictureUrl?: string;
  /** The AI version chosen for the book (SS-86), shown over the drawing until the child keeps their own. */
  readonly aiPicture?: { readonly imageUrl: string; readonly label: AiLabelView };
  /** The outline's note for this page (SS-70), if the pages came from a plan. */
  readonly note?: string;
  /** The AI helper label, when the note comes from an AI storyline the author picked (SS-239). */
  readonly noteLabel?: AiLabelView;
  /** An AI idea for this page the author chose to use (SS-234), always with its label. */
  readonly idea?: { readonly text: string; readonly label: AiLabelView };
  /**
   * AI can write the book's empty pages (SS-247): this page has no words, this
   * person writes here, and the plan has enough story. Display only: the
   * server action checks again.
   */
  readonly emptyPages?: { readonly label: AiLabelView };
  /** The AI helper label, when AI drafted words that went onto this page (SS-247). */
  readonly draftedLabel?: AiLabelView;
  /** They were the page's first words, and this person may undo them (SS-248). */
  readonly canUndoDraft?: boolean;
  /** What this person may change here (SS-87); both when not given. */
  readonly canWrite?: boolean;
  readonly canDraw?: boolean;
  /**
   * The family's character library (SS-75), when this person may use it on
   * this page: the family's parents and children, never a co-author.
   */
  readonly characters?: { readonly initial: readonly CharacterTile[]; readonly limit: number };
  /**
   * Photos of paper drawings (SS-74), when this person may change the
   * page's picture: the book's uploads, and whether new ones are open
   * (display only: the server actions check again).
   */
  readonly paperDrawings?: { readonly initial: readonly PaperDrawingTile[]; readonly enabled: boolean };
  /**
   * Magic Polish (SS-84), when this person may change the page's picture,
   * the page has a drawing, the AI level is Full and the helper is switched
   * on for the family: the picture with its versions, whose drawing it is,
   * and the latest request. Display only: the server actions check again.
   */
  readonly magicPolish?: {
    readonly label: AiLabelView;
    readonly picture: PagePictureView;
    readonly madeBy: string;
    readonly latest: MagicPolishStatus | null;
  };
  /**
   * Page pictures (SS-237), for the same people while that helper is switched
   * on: storybook pictures from the page's words. Display only: the server
   * actions check again.
   */
  readonly pagePictures?: {
    readonly label: AiLabelView;
    readonly picture: PagePictureView;
    readonly madeBy: string;
    readonly latest: MagicPolishStatus | null;
  };
  /**
   * Story Coach (SS-77), when this person writes here and the page's AI
   * level is Light or Full. Display only: the server action checks again.
   */
  readonly storyCoach?: { readonly label: AiLabelView };
  /**
   * The word helper (SS-78), when this person writes here, the page's AI
   * level is Light or Full and the helper is switched on for the family.
   * Display only: the server actions check again.
   */
  readonly wordHelper?: { readonly label: AiLabelView };
  /**
   * "Hear my page" (SS-78), under the same conditions for read-back, with
   * its "Computer voice" label. Display only: the endpoint checks again.
   */
  readonly readBack?: { readonly label: AiLabelView };
  /**
   * Parent-mode writing help (SS-80), when the family's parent writes a page
   * of their parent-mode book in a parent session. Never on a child's
   * screen. Display only: the server action checks again.
   */
  readonly writingHelp?: { readonly label: AiLabelView };
  /**
   * An AI draft of this page's words (SS-235, SS-240), for whoever writes the
   * page at AI level Full while the helper is switched on, on a book made from
   * a story plan (in a parent-written book, only its parent). Display only:
   * the server action checks again.
   */
  readonly pageDraft?: { readonly label: AiLabelView };
  /**
   * Voice typing (SS-72), when this person may write here, the family has
   * turned voice typing on, and the `voice-to-text` flag and a signed speech
   * vendor are on. Display only: the endpoint checks again.
   */
  readonly voiceTyping?: boolean;
  /**
   * Scribe mode (SS-72): the family's parent on a co-authored book, with the
   * children they can write for. Display only: the save checks again.
   */
  readonly scribe?: { readonly children: readonly ScribeChoice[]; readonly creditedChild: string | null; readonly lockedToOther: boolean };
}

const libraryActions: LibraryActions = {
  startSave: startCharacterSaveAction,
  list: listCharactersAction,
  remove: removeCharacterAction,
  put: putPng,
  load: loadAsObjectUrl,
};

const magicPolishActions: MagicPolishActions = {
  request: requestMagicPolishAction,
  status: magicPolishStatusAction,
  choose: chooseAiVersionAction,
  keepOriginal: keepOriginalDrawingAction,
};

const pagePictureActions: PagePictureActions = {
  request: requestPagePictureAction,
  status: pagePictureStatusAction,
  choose: chooseAiVersionAction,
  keepOriginal: keepOriginalDrawingAction,
};

const paperActions: PaperActions = {
  startUpload: startPaperDrawingUploadAction,
  process: processPaperDrawingAction,
  list: listPaperDrawingsAction,
  remove: removePaperDrawingAction,
  put: putPhoto,
  load: loadAsObjectUrl,
};

/**
 * One page of a saved book (SS-70): the page editor wired to the server
 * actions that save its words, layout and drawing, with the outline's note
 * above it and links to the pages around it. The helpers sit beside the page
 * where there is room, in two groups: the picture and the words (SS-246).
 * `children` is what follows the page: suggestions and earlier versions.
 */
export function BookPageEditor({ page, trim, mode, children }: { page: BookPageView; trim: TrimId; mode: EditorMode; children?: ReactNode }) {
  const [aiPicture, setAiPicture] = useState(page.aiPicture);
  const library = useCharacterLibrary({
    bookId: page.bookId,
    pageId: page.pageId,
    initial: page.characters?.initial ?? [],
    limit: page.characters?.limit ?? 0,
    actions: libraryActions,
  });
  const paper = usePaperDrawings({
    bookId: page.bookId,
    pageId: page.pageId,
    initial: page.paperDrawings?.initial ?? [],
    enabled: page.paperDrawings?.enabled ?? false,
    actions: paperActions,
  });
  const [keeping, setKeeping] = useState(false);
  const keepMine = async () => {
    setKeeping(true);
    try {
      const result = await keepOriginalDrawingAction({ pageId: page.pageId });
      if (result.ok && result.picture.shownVersionId === null) setAiPicture(undefined);
    } finally {
      setKeeping(false);
    }
  };
  // A choice in an AI picture picker (SS-84, SS-237) changes what the page shows at once.
  const showPicture = useCallback((picture: PagePictureView) => {
    const shown = picture.versions.find((v) => v.id === picture.shownVersionId);
    setAiPicture(shown ? { imageUrl: shown.imageUrl, label: shown.label } : undefined);
  }, []);
  // Scribe mode (SS-72): who the parent is writing for, read when each save goes.
  // Off until the parent picks a child: their own words are never credited to a child by default.
  const [scribeFor, setScribeFor] = useState<string | null>(null);
  const scribeRef = useRef<string | null>(null);
  // The page's credit as each save leaves it, so the choices match what the server allows (Codex, PR #92).
  const [credit, setCredit] = useState<ScribeCredit>(() => ({
    hasWords: page.text.trim() !== "",
    creditedChild: page.scribe?.creditedChild ?? null,
    lockedToOther: page.scribe?.lockedToOther ?? false,
  }));
  // Whether to say that AI drafted words on this page (SS-247).
  const [draftedLabel, setDraftedLabel] = useState(page.draftedLabel);
  const [canUndoDraft, setCanUndoDraft] = useState(page.canUndoDraft ?? false);
  useDraftedWords({
    bookId: page.bookId,
    pageId: page.pageId,
    empty: !credit.hasWords,
    onWords: (words) => {
      setCredit((was) => creditAfterSave(was, words, null));
      setDraftedLabel(page.emptyPages?.label ?? page.pageDraft?.label);
      setCanUndoDraft(page.canWrite ?? true);
    },
  });
  // Once a page draft joins the words, taking them all off is no longer an undo of the story draft (the server says the same).
  const keptPageDraft = (taken: boolean) => {
    if (taken) setCanUndoDraft(false);
    return taken;
  };
  const choices = page.scribe ? scribeChoices(page.scribe.children, credit) : [];
  // A child the page can no longer be written for is no longer chosen.
  const scribing = choices.some((c) => c.childProfileId === scribeFor) ? scribeFor : null;
  useEffect(() => {
    scribeRef.current = scribing;
  }, [scribing]);
  const scribeName = choices.find((c) => c.childProfileId === scribing)?.nickname;
  // Words typed for one person are saved for them before the choice changes:
  // the autosave waits, so a change made first would credit them to the new
  // choice (Codex, PR #92). A flush that doesn't land keeps the old choice.
  const [switchingScribe, setSwitchingScribe] = useState(false);
  const chooseScribe = async (next: string | null) => {
    if (next === scribing || switchingScribe) return;
    setSwitchingScribe(true);
    try {
      if (await flushPendingSaves()) {
        scribeRef.current = next;
        setScribeFor(next);
      }
    } finally {
      setSwitchingScribe(false);
    }
  };
  const saveText = async (text: string): Promise<SaveTextResult> => {
    const forChild = scribeRef.current;
    const result = await savePageTextAction(forChild === null ? { pageId: page.pageId, text } : { pageId: page.pageId, text, scribeFor: forChild }).catch((error: unknown) => {
      noteActionError(error);
      throw error;
    });
    if (result.ok) setCredit((was) => creditAfterSave(was, text, forChild));
    // Someone else's first words landed first (code-review, PR #92): stop
    // scribing and say so; the words stay on screen and the next save goes
    // out as an ordinary edit, which keeps their credit.
    if (!result.ok && result.reason === "credit") {
      scribeRef.current = null;
      setScribeFor(null);
      setCredit({ hasWords: true, creditedChild: null, lockedToOther: true });
    }
    // A refused save leaves the words on screen; the next change tries again.
    if (!result.ok) throw new Error("Page text not saved");
    return { personalInfo: result.personalInfo };
  };
  // Drawing saves that landed, for Magic Polish (SS-84): each one is a new original to polish.
  const [drawingSaves, setDrawingSaves] = useState(0);
  const saveDrawing = async (png: Blob) => {
    const saved = await saveDrawingPng(png, { bookId: page.bookId, pageId: page.pageId }, { startUpload: startDrawingUploadAction, setDrawing: setPageDrawingAction, put: putPng });
    if (saved) setDrawingSaves((n) => n + 1);
    return saved;
  };
  // The layout save in flight, and a layout the server doesn't have yet, so a
  // restore (SS-76) waits for the save and resends one that failed, stopping
  // only if it still doesn't land.
  const layoutSave = useRef<{ inFlight: Promise<boolean>; unsaved: LayoutId | null }>({ inFlight: Promise.resolve(true), unsaved: null });
  const pageId = page.pageId;
  const reportLayout = useSaveReporter();
  const saveLayout = useCallback(
    (layout: LayoutId) => {
      const state = layoutSave.current;
      state.unsaved = layout;
      reportLayout("saving");
      const saving = savePageLayoutAction({ pageId, layout }).then(
        (result) => {
          if (result.ok && state.unsaved === layout) state.unsaved = null;
          return result.ok;
        },
        (error: unknown) => {
          noteActionError(error);
          return false;
        },
      );
      state.inFlight = saving;
      // A newer layout reports for itself.
      void saving.then(() => {
        if (state.inFlight === saving) reportLayout(state.unsaved === null ? "saved" : "failed");
      });
    },
    [pageId, reportLayout],
  );
  useEffect(
    () =>
      registerPendingSave(async () => {
        const state = layoutSave.current;
        await state.inFlight;
        if (state.unsaved !== null) {
          saveLayout(state.unsaved);
          await state.inFlight;
        }
        return state.unsaved === null;
      }),
    [saveLayout],
  );

  const saveState = useSaveState();
  const base = `/books/${encodeURIComponent(page.bookId)}`;
  return (
    <div className="flex flex-col gap-4">
      <PageJump bookId={page.bookId} number={page.number} pageCount={page.pageCount} />
      <PageEditor
        key={page.pageId}
        pageId={page.pageId}
        trim={trim}
        mode={mode}
        initialLayout={page.layout}
        initialText={page.text}
        savedPictureUrl={page.savedPictureUrl}
        aiPicture={aiPicture ? { ...aiPicture, hasDrawing: page.savedPictureUrl !== undefined || drawingSaves > 0, busy: keeping, onKeepOriginal: () => void keepMine() } : undefined}
        onSaveText={saveText}
        onSaveDrawing={saveDrawing}
        onLayoutChange={saveLayout}
        canWrite={page.canWrite ?? true}
        canDraw={page.canDraw ?? true}
        characters={page.characters ? library : undefined}
        paperDrawings={page.paperDrawings ? paper : undefined}
        abovePage={
          <>
            {page.readBack ? <ReadBackButton key={`read-back-${page.pageId}`} pageId={page.pageId} label={page.readBack.label} fetchAudio={postReadBack} /> : null}
            {page.note ? (
              <p className="rounded-[18px] bg-white p-4 font-story text-[20px]">
                <span className="block text-[14px] font-bold text-teal">Your plan says</span>
                {page.note}
                {page.noteLabel ? <AiHelperLabel label={page.noteLabel} /> : null}
              </p>
            ) : null}
            {page.idea ? (
              <div className="flex flex-col items-start gap-1 rounded-[18px] bg-ai-soft p-4" data-testid="page-idea">
                <AiHelperLabel label={page.idea.label} kid />
                <p className="font-story text-[20px]">{page.idea.text}</p>
              </div>
            ) : null}
            {page.emptyPages ? (
              <WriteEmptyPages
                key={`write-empty-${page.pageId}`}
                bookId={page.bookId}
                label={page.emptyPages.label}
                empty={!credit.hasWords}
                write={writeStoryDraftAction}
              />
            ) : null}
            {draftedLabel && credit.hasWords ? (
              <DraftedWords
                key={`drafted-words-${page.pageId}`}
                pageId={page.pageId}
                label={draftedLabel}
                canUndo={canUndoDraft}
                undo={undoStoryDraftAction}
                onUndone={() => {
                  setCredit((was) => creditAfterSave(was, "", null));
                  setDraftedLabel(undefined);
                  setCanUndoDraft(false);
                }}
              />
            ) : null}
          </>
        }
        underPage={
          <SaveBar
            state={saveState}
            // The flipbook shows the whole book, and is where it's sent for approval.
            next={page.number < page.pageCount ? { href: `${base}/pages/${page.number + 1}`, label: `Save and go to page ${page.number + 1}` } : { href: `${base}/flipbook`, label: "Finish and see my book" }}
          />
        }
        pictureHelpers={
          <>
            {page.magicPolish ? (
              <MagicPolishPanel
                key={`magic-polish-${page.pageId}`}
                pageId={page.pageId}
                label={page.magicPolish.label}
                picture={page.magicPolish.picture}
                madeBy={page.magicPolish.madeBy}
                latest={page.magicPolish.latest}
                drawingSaves={drawingSaves}
                actions={magicPolishActions}
                onPictureChange={showPicture}
              />
            ) : null}
            {page.pagePictures ? (
              <PagePicturePanel
                key={`page-pictures-${page.pageId}`}
                pageId={page.pageId}
                label={page.pagePictures.label}
                picture={page.pagePictures.picture}
                madeBy={page.pagePictures.madeBy}
                latest={page.pagePictures.latest}
                drawingSaves={drawingSaves}
                actions={pagePictureActions}
                onPictureChange={showPicture}
              />
            ) : null}
          </>
        }
        wordHelpers={
          hasWordHelpers(page) ? (
            <>
              {page.scribe ? <ScribePanel choices={choices} selected={scribing} onSelect={(next) => void chooseScribe(next)} lockedToOther={credit.lockedToOther} busy={switchingScribe} /> : null}
              {page.voiceTyping && (page.canWrite ?? true) ? (
                <VoiceTypingPanel pageId={page.pageId} transcribe={postVoiceClip} onAdd={(words) => appendPageWords(page.pageId, words)} scribingFor={scribeName} />
              ) : null}
              {page.storyCoach ? <StoryCoachPanel pageId={page.pageId} label={page.storyCoach.label} ask={askStoryCoachAction} /> : null}
              {page.wordHelper && (page.canWrite ?? true) ? (
                <WordHelperPanel
                  key={`word-helper-${page.pageId}`}
                  pageId={page.pageId}
                  label={page.wordHelper.label}
                  ask={askWordHelperAction}
                  accept={acceptWordSuggestionAction}
                  onUse={(from, to) => swapPageWord(page.pageId, from, to)}
                />
              ) : null}
              {page.pageDraft && (page.canWrite ?? true) ? (
                <PageDraftPanel
                  key={`page-draft-${page.pageId}`}
                  pageId={page.pageId}
                  label={page.pageDraft.label}
                  ask={askPageDraftAction}
                  keep={keepPageDraftAction}
                  hasWords={credit.hasWords}
                  fits={(words, rewrite) => pageWordsFit(page.pageId, words, rewrite)}
                  onAdd={(words) => keptPageDraft(appendPageWords(page.pageId, words))}
                  onReplace={(words) => keptPageDraft(setPageWords(page.pageId, words))}
                />
              ) : null}
              {page.writingHelp ? <ParentWritingHelpPanel pageId={page.pageId} label={page.writingHelp.label} ask={askParentWritingHelpAction} /> : null}
            </>
          ) : undefined
        }
        afterPage={children}
      />
    </div>
  );
}
