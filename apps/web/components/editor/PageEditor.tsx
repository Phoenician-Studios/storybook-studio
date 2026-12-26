"use client";

import { BLEED_IN, pageGeometry, type Box, type LayoutId, type TrimId } from "@storybook-studio/book-layout";
import type { JSONContent } from "@tiptap/react";
import { useCallback, useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { cutOutCharacter } from "@/lib/drawing/character";
import { clearToasts, toastsForThisPage } from "@/lib/toast";
import { noteActionError } from "@/lib/outdatedPage";
import { addItem, addLayer, canAddLayer, findItem, flipCharacter, removeItem, setLayerVisible, updatePlaced, itemCount } from "@/lib/drawing/edit";
import { fillAt } from "@/lib/drawing/fill-raster";
import { canRedo, canUndo, commit, redo, startHistory, undo, type History } from "@/lib/drawing/history";
import {
  emptyDrawing,
  isPlaced,
  type Drawing,
  type PlacedItem,
  type ShapeKind,
  type StickerKind,
  type Tool,
} from "@/lib/drawing/types";
import { registerPendingSave, registerWordSwapper, registerWordsAppender, registerWordsLock, registerWordsReplacer, registerWordsSetter } from "@/lib/editor/pendingSaves";
import { appendWords, maxPageTextLength } from "@/lib/voice/wav";
import { plainText } from "@/lib/editor/plainText";
import { swapFirstWord } from "@/lib/editor/spelling";
import { useSaveReporter } from "@/lib/editor/saveState";
import type { Speller } from "@/lib/editor/speller";
import { AiPictureOverlay } from "@/components/ai/AiPictureOverlay";
import type { AiLabelView } from "@/components/ai/types";
import { browserSpeller } from "@/lib/editor/worker-speller";
import { CharacterPanel } from "./CharacterPanel";
import { DrawingCanvas } from "./DrawingCanvas";
import type { CharacterLibrary } from "./useCharacterLibrary";
import { PaperDrawingPanel } from "./PaperDrawingPanel";
import type { PaperDrawingTray } from "./usePaperDrawings";
import { useAvailableWidth } from "./useAvailableWidth";
import { loadSavedPicture, useDrawingAutosave, type SaveDrawing } from "./useDrawingAutosave";
import { textToContent } from "@/lib/editor/plainText";
import { LayersPanel } from "./LayersPanel";
import { LayoutPicker } from "./LayoutPicker";
import { PageTextBox, type AppendToTextBox, type SetInTextBox, type SwapInTextBox } from "./PageTextBox";
import { PersonalInfoPrompt } from "./PersonalInfoPrompt";
import { PlacePanel } from "./PlacePanel";
import { crayonColors, ToolRail } from "./ToolRail";

/** The widest a page is shown; a narrower window makes it smaller. */
const SINGLE_PAGE_WIDTH_PX = 640;
const SPREAD_WIDTH_PX = 1000;
/** New shapes and stickers start this wide, in inches. */
const PLACED_SIZE_IN = 1.5;
/** How far one arrow press moves a shape or sticker, in inches. */
const NUDGE_IN = 0.25;
const MIN_SIZE_IN = 0.4;
const MAX_SIZE_IN = 6;
/** A character put on the page starts this wide (SS-75), or half the picture if that's smaller. */
const CHARACTER_SIZE_IN = 2.5;

/**
 * A character's width (its `size`) with its longest side kept between the
 * shapes' and stickers' limits (SS-75): a tall, narrow cut-out is bounded by
 * its height, so it can always be made small enough to fit the picture.
 */
export function clampCharacterSize(size: number, aspect: number): number {
  const tall = Math.max(1, aspect);
  return Math.min(MAX_SIZE_IN, Math.max(MIN_SIZE_IN, size * tall)) / tall;
}

/** The width a character starts at: at most `CHARACTER_SIZE_IN` on its longest side, half the picture's width and 60% of its height. */
export function initialCharacterSize(aspect: number, picture: Box): number {
  const target = Math.min(CHARACTER_SIZE_IN / Math.max(1, aspect), picture.width / 2, (picture.height * 0.6) / aspect);
  return clampCharacterSize(target, aspect);
}

/** A character's picture loaded for drawing on the canvas, with its height over width. */
export async function loadCharacterImage(src: string): Promise<{ image: CanvasImageSource; aspect: number }> {
  const image = new Image();
  image.src = src;
  await image.decode();
  return { image, aspect: image.naturalWidth > 0 ? image.naturalHeight / image.naturalWidth : 1 };
}

/** How long the words rest before they're saved. */
const SAVE_DELAY_MS = 1200;

/** What saving the page's words tells the editor (the story-text filter, SS-106). */
export interface SaveTextResult {
  readonly personalInfo: boolean;
}

/** Junior (5–8) or Explorer (9–12). Comes from the child profile once SS-63 lands. */
export type EditorMode = "junior" | "explorer";

/**
 * One page of the book: its layout, its words and its picture. The words are
 * saved through `onSaveText` when the caller passes one (SS-106); the editor
 * route doesn't yet, as it loads no book, so there everything lives only in
 * this browser tab.
 */
export function PageEditor({
  trim,
  initialLayout = "picture_top",
  mode = "junior",
  speller: providedSpeller,
  onSaveText,
  onSaveDrawing,
  initialText,
  savedPictureUrl,
  onLayoutChange,
  canWrite = true,
  canDraw = true,
  saveDelayMs = SAVE_DELAY_MS,
  pageId = "",
  aiPicture,
  characters,
  paperDrawings,
  cutOut = cutOutCharacter,
  loadImage = loadCharacterImage,
  loadBase = loadSavedPicture,
  abovePage,
  underPage,
  pictureHelpers,
  wordHelpers,
  afterPage,
}: {
  trim: TrimId;
  initialLayout?: LayoutId;
  /** Layers are for Explorer mode only. */
  mode?: EditorMode;
  /** Tests pass a speller; the app uses the dictionary in a web worker. */
  speller?: Speller;
  /**
   * Saves the page's words on the server, exactly as written (a server action
   * calling `updatePageText`). When it reports personal information, the
   * gentle prompt shows. Without it nothing is saved (no book loaded yet).
   */
  onSaveText?: (text: string) => Promise<SaveTextResult>;
  /**
   * Saves the page's picture as a print PNG (SS-73 step 4): uploads it and
   * puts it on the page. Called a short while after the drawing changes.
   * Without it nothing is saved.
   */
  onSaveDrawing?: SaveDrawing;
  /** The page's saved words (SS-70), one paragraph per line, exactly as written. */
  initialText?: string;
  /**
   * The page's saved picture (a signed URL, SS-73). Shown under the drawing
   * tools, and kept under anything drawn on top when the picture is saved again.
   */
  savedPictureUrl?: string;
  /** Saves a new layout for the page (SS-70). */
  onLayoutChange?: (layout: LayoutId) => void;
  /** Whether this person may change the words (SS-87: writer or editor; grown-ups always). */
  canWrite?: boolean;
  /** Whether this person may change the picture (SS-87: illustrator or editor; grown-ups always). */
  canDraw?: boolean;
  saveDelayMs?: number;
  /** The page this editor edits, so words saved for it elsewhere (a suggestion taken, SS-90) reach only it. */
  pageId?: string;
  /**
   * An AI version is in the book in place of the child's drawing (SS-86):
   * shown with its "AI helper" label and the one-tap undo. The drawing stays
   * here, kept, under it.
   */
  aiPicture?: { readonly imageUrl: string; readonly label: AiLabelView; readonly hasDrawing?: boolean; readonly busy?: boolean; readonly onKeepOriginal: () => void };
  /**
   * The family's character library (SS-75): "My characters" to put on the
   * page, and saving the picture (or a part of it) as a new one. Without it
   * (a co-author, the preview) the panel doesn't show.
   */
  characters?: CharacterLibrary;
  /**
   * Photos of paper drawings (SS-74): "Photo of paper" in the tool rail opens
   * the panel to take or choose a photo and put a checked one on the page.
   * Without it (the preview) the button doesn't show.
   */
  paperDrawings?: PaperDrawingTray;
  /** Tests pass fakes: jsdom has no canvas or image decoding. */
  cutOut?: typeof cutOutCharacter;
  loadImage?: (src: string) => Promise<{ image: CanvasImageSource; aspect: number }>;
  loadBase?: (url: string) => Promise<CanvasImageSource>;
  /** Shown over the page, as wide as the tools and the page together: the plan's note, for example. */
  abovePage?: ReactNode;
  /** Shown right under the page, as wide as the tools and the page together: the save bar. */
  underPage?: ReactNode;
  /** Panels that help with the picture, under the page's own picture panels (SS-246). */
  pictureHelpers?: ReactNode;
  /** Panels that help with the words, in a column of their own where there is room (SS-246). */
  wordHelpers?: ReactNode;
  /** What comes after the page and its helpers: under the page where the helpers sit beside it, else last. */
  afterPage?: ReactNode;
}) {
  const [layout, setLayout] = useState<LayoutId>(initialLayout);
  const [content, setContent] = useState<JSONContent | undefined>(() => (initialText ? textToContent(initialText) : undefined));
  // Bumped when words saved elsewhere replace the text box's (SS-90), so it reloads them.
  const [textVersion, setTextVersion] = useState(0);
  // Locked while a suggestion's words are being put in (SS-90).
  const [wordsLocked, setWordsLocked] = useState(false);
  const wordsLockedRef = useRef(wordsLocked);
  // The open text box's appender (SS-72), filled by PageTextBox.
  const textBoxAppend = useRef<AppendToTextBox | null>(null);
  const textBoxSwap = useRef<SwapInTextBox | null>(null);
  const textBoxSet = useRef<SetInTextBox | null>(null);
  // The words now, for voice typing's appender, which must answer at once (SS-72).
  const contentRef = useRef(content);
  useEffect(() => {
    contentRef.current = content;
  }, [content]);
  const canWriteRef = useRef(canWrite);
  useEffect(() => {
    wordsLockedRef.current = wordsLocked;
    canWriteRef.current = canWrite;
  }, [wordsLocked, canWrite]);
  // The prompt shows when a save finds personal information, and stays away
  // once dismissed until a save finds none and a later one finds some again.
  const [personalInfo, setPersonalInfo] = useState<"none" | "showing" | "dismissed">("none");
  const saveRef = useRef(onSaveText);
  useEffect(() => {
    saveRef.current = onSaveText;
  }, [onSaveText]);
  // One save at a time, in order: while a save is in flight, only the newest
  // words wait, and go once it finishes. Overlapping saves could otherwise
  // land out of order and store older words over newer ones. Only the result
  // for the newest words moves the prompt.
  const reportSave = useSaveReporter();
  const inFlight = useRef(false);
  const queued = useRef<string | null>(null);
  // Waiting for every save to finish (flushPendingSaves, SS-90).
  const settled = useRef<(() => void)[]>([]);
  // The last save failed: its words are only on screen (SS-76: a restore must not replace them).
  const lastFailed = useRef(false);
  // Words not sent yet: a change waiting for its pause, or words whose save failed.
  const waitingText = useRef<string | null>(null);
  // The words the server has (or is getting): the opening words, then each one sent.
  const lastSent = useRef<string | null>(null);
  // The last words a save confirmed (null: none yet, the opening words stand).
  const confirmed = useRef<string | null>(null);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const runSave = useCallback((first: string) => {
    const start = (text: string) => {
      const save = saveRef.current;
      if (save === undefined) return;
      lastSent.current = text;
      inFlight.current = true;
      reportSave("saving");
      save(text)
        .then(
          (result) => {
            confirmed.current = text;
            lastFailed.current = false;
            if (!mounted.current || queued.current !== null) return;
            setPersonalInfo((was) => (!result.personalInfo ? "none" : was === "dismissed" ? "dismissed" : "showing"));
          },
          // A failed save leaves the words on screen; the next change tries
          // again. The server still has the last confirmed words, so going
          // back to these words must save them again. With no newer words
          // waiting, these wait again, so a flush (SS-76: before a restore)
          // or leaving the page retries them without another change.
          () => {
            lastSent.current = confirmed.current;
            lastFailed.current = true;
            if (queued.current === null && waitingText.current === null) waitingText.current = text;
          },
        )
        .finally(() => {
          inFlight.current = false;
          const next = queued.current;
          queued.current = null;
          // Newer words still go after the editor closes (the child moved to another page).
          if (next !== null) start(next);
          else {
            // Words typed during a save that landed wait for their own.
            reportSave(lastFailed.current ? "failed" : waitingText.current === null ? "saved" : "saving");
            for (const resolve of settled.current.splice(0)) resolve();
          }
        });
    };
    if (inFlight.current) queued.current = first;
    else start(first);
  }, [reportSave]);
  // The words it opened with aren't saved again; a change waits for a pause,
  // and is sent at once if the editor closes or the tab is hidden first.
  const [openedContent] = useState(content);
  useEffect(() => {
    if (content === undefined || content === openedContent || saveRef.current === undefined) return;
    const text = plainText(content);
    // The editor normalizing the opening words, or a change undone before
    // its save, leaves the words the server already has: nothing to send.
    if (lastSent.current === null) lastSent.current = openedContent === undefined ? "" : plainText(openedContent);
    // What the server ends up with: the newest words waiting behind a save in flight, else the last sent.
    if (text === (queued.current ?? lastSent.current)) {
      waitingText.current = null;
      // Back to the words the server has, with no save in flight: nothing is unsaved (SS-76).
      if (!inFlight.current && queued.current === null) {
        lastFailed.current = false;
        reportSave("saved");
      }
      return;
    }
    waitingText.current = text;
    reportSave("saving");
    const timer = setTimeout(() => {
      // A flush (or the tab hiding) may have sent these words already.
      if (waitingText.current !== text) return;
      waitingText.current = null;
      runSave(text);
    }, saveDelayMs);
    return () => clearTimeout(timer);
  }, [content, openedContent, saveDelayMs, runSave, reportSave]);
  useEffect(() => {
    const sendWaiting = () => {
      const text = waitingText.current;
      waitingText.current = null;
      if (text !== null) runSave(text);
    };
    const onVisibility = () => {
      if (document.visibilityState === "hidden") sendWaiting();
    };
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("pagehide", sendWaiting);
    // Before another action replaces the words (taking a suggestion, SS-90):
    // send what's waiting and wait until every save has landed.
    const unregister = registerPendingSave(() => {
      sendWaiting();
      if (!inFlight.current) return Promise.resolve(!lastFailed.current);
      return new Promise<boolean>((resolve) => settled.current.push(() => resolve(!lastFailed.current)));
    });
    // Words the server just saved for this page (a suggestion taken): show
    // them as saved, so they aren't sent back. Only the text box reloads.
    const unregisterWords = registerWordsReplacer(pageId, (text) => {
      waitingText.current = null;
      // The server saved these words: they're both sent and confirmed.
      lastSent.current = text;
      confirmed.current = text;
      if (!inFlight.current) reportSave("saved");
      setContent(textToContent(text));
      setTextVersion((v) => v + 1);
    });
    const unregisterLock = registerWordsLock(pageId, setWordsLocked);
    // Voice typing (SS-72): dictated words go after the page's words, as a
    // change the child made, so the usual autosave sends them.
    // Words that would take the page past what the server saves are refused,
    // so the panel keeps them instead of losing them unsaved (Codex, PR #92).
    const unregisterAppend = registerWordsAppender(pageId, (words, checkOnly) => {
      if (!canWriteRef.current || wordsLockedRef.current) return false;
      // The text box takes them as an edit, through its fit-to-box guard (Codex, PR #92).
      const box = textBoxAppend.current;
      if (box) return box(words, checkOnly);
      // A layout with no words on show: the words are kept for a layout with words, as typed words are.
      const was = contentRef.current;
      const combined = appendWords(was === undefined ? "" : plainText(was), words);
      if (combined.length > maxPageTextLength) return false;
      if (checkOnly) return true;
      const next = textToContent(combined);
      contentRef.current = next;
      setContent(next);
      setTextVersion((v) => v + 1);
      return true;
    });
    // A parent's new version of the page (SS-238): it takes the place of the
    // words as an edit, only when the parent taps "Use this instead".
    const unregisterSetter = registerWordsSetter(pageId, (words, checkOnly) => {
      if (!canWriteRef.current || wordsLockedRef.current) return false;
      const box = textBoxSet.current;
      if (box) return box(words, checkOnly);
      // A layout with no words on show: the words are kept for a layout with words, as typed words are.
      if (words.length > maxPageTextLength) return false;
      if (checkOnly) return true;
      const next = textToContent(words);
      contentRef.current = next;
      setContent(next);
      setTextVersion((v) => v + 1);
      return true;
    });
    // The word helper (SS-78): one word swapped for another, only when the
    // child taps "Use". It joins the page as a change the child made, so the
    // usual autosave sends it.
    const unregisterSwap = registerWordSwapper(pageId, (from, to) => {
      if (!canWriteRef.current || wordsLockedRef.current) return false;
      // The text box takes it as an edit, through its fit-to-box guard.
      const box = textBoxSwap.current;
      if (box) return box(from, to);
      // A layout with no words on show: the swap is kept for a layout with words, as typed words are.
      const was = contentRef.current;
      const swapped = was === undefined ? null : swapFirstWord(plainText(was), from, to);
      if (swapped === null || swapped.length > maxPageTextLength) return false;
      const next = textToContent(swapped);
      contentRef.current = next;
      setContent(next);
      setTextVersion((v) => v + 1);
      return true;
    });
    return () => {
      unregister();
      unregisterWords();
      unregisterLock();
      unregisterAppend();
      unregisterSetter();
      unregisterSwap();
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("pagehide", sendWaiting);
      sendWaiting();
    };
  }, [runSave, reportSave, pageId]);
  const [history, setHistory] = useState<History>(() => startHistory(emptyDrawing));
  const [tool, setTool] = useState<Tool>("crayon");
  const [color, setColor] = useState<string>(crayonColors[0].value);
  const [shape, setShape] = useState<ShapeKind>("circle");
  const [sticker, setSticker] = useState<StickerKind>("sun");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [activeLayerId, setActiveLayerId] = useState<string>(emptyDrawing.layers[0]?.id ?? "");
  const drawing = history.present;
  useDrawingAutosave({ drawing, trim, layout, save: onSaveDrawing, baseUrl: savedPictureUrl });
  // The saved picture's signed URL stops working once a save replaces it, so
  // the preview shows a copy kept in this tab (a blob: URL) as soon as it's loaded.
  const [pictureCopy, setPictureCopy] = useState<string | undefined>(undefined);
  // The picture the editor opened on, for the whole session, as the autosave
  // keeps it under the drawing (useDrawingAutosave): a later URL (the page
  // re-rendered in place, for example opening its history, SS-76) already
  // holds this session's strokes, and showing it would leave erased ones behind.
  const [openedPictureUrl] = useState(savedPictureUrl);
  useEffect(() => {
    if (!openedPictureUrl) return;
    let objectUrl: string | undefined;
    let cancelled = false;
    fetch(openedPictureUrl, { credentials: "same-origin" })
      .then((response) => (response.ok ? response.blob() : null))
      .then((blob) => {
        if (cancelled || !blob) return;
        objectUrl = URL.createObjectURL(blob);
        setPictureCopy(objectUrl);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [openedPictureUrl]);
  const shownPicture = pictureCopy ?? openedPictureUrl;
  // While an AI version is in the book (SS-86), the child's drawing is kept
  // untouched under it: no tool, panel, undo or key may change it unseen.
  const drawingLocked = aiPicture !== undefined || !canDraw;
  const speller = providedSpeller ?? browserSpeller;

  const geometry = pageGeometry(trim, layout);
  const trimWidthIn = geometry.trimBox.width;
  const isSpread = geometry.pageCount === 2;
  const fullWidthPx = isSpread ? SPREAD_WIDTH_PX : SINGLE_PAGE_WIDTH_PX;
  // The page fits the room it has, so a phone or a tablet never scrolls sideways (SS-246).
  const [pageColumn, availablePx] = useAvailableWidth();
  const fullPxPerIn = fullWidthPx / trimWidthIn;
  const pxPerIn = Math.min(fullWidthPx, availablePx ?? fullWidthPx) / trimWidthIn;
  const [notesSlot, setNotesSlot] = useState<HTMLElement | null>(null);
  const picture = geometry.picture;
  // Undo can remove the selected item or the active layer: fall back gracefully.
  const selectedItem = selectedId ? findItem(drawing, selectedId) : undefined;
  const selected: PlacedItem | undefined = selectedItem && isPlaced(selectedItem) ? selectedItem : undefined;
  const activeLayer = drawing.layers.find((l) => l.id === activeLayerId) ?? drawing.layers.at(-1);
  const layerId = activeLayer?.id ?? "";

  const change = (edit: (d: Drawing) => Drawing) => setHistory((h) => commit(h, edit(h.present)));
  // Nothing can be drawn or added on a hidden layer: it wouldn't show, or print.
  const layerHidden = activeLayer ? !activeLayer.visible : false;
  const placedOnLayer = (activeLayer?.items ?? []).filter(isPlaced);

  const place = (at: { x: number; y: number }, kind: { shape: ShapeKind } | { sticker: StickerKind }) => {
    if (layerHidden) return;
    const id = crypto.randomUUID();
    const item: PlacedItem =
      "shape" in kind
        ? { kind: "shape", id, shape: kind.shape, color, x: at.x, y: at.y, size: PLACED_SIZE_IN }
        : { kind: "sticker", id, sticker: kind.sticker, x: at.x, y: at.y, size: PLACED_SIZE_IN };
    change((d) => addItem(d, layerId, item));
    setSelectedId(id);
  };
  const placeCurrent = (at: { x: number; y: number }) => {
    // Only the shapes and stickers tools add something on a tap. With a
    // character being moved (SS-75), tapping an empty spot just lets go of it.
    if (tool === "shapes") place(at, { shape });
    else if (tool === "stickers") place(at, { sticker });
    else setSelectedId(null);
  };

  const nudge = (dx: number, dy: number) => {
    if (!selected || !picture) return;
    const to = clampToBox({ x: selected.x + dx * NUDGE_IN, y: selected.y + dy * NUDGE_IN }, picture);
    change((d) => updatePlaced(d, selected.id, to));
  };
  // The character library (SS-75): whether a save or removal is running. What just happened is a toast (SS-241).
  const [libraryBusy, setLibraryBusy] = useState(false);
  const placeCharacter = async (characterId: string) => {
    const tile = characters?.tiles.find((t) => t.id === characterId);
    if (!tile?.src || !picture || layerHidden) return;
    const toasts = toastsForThisPage();
    let loaded: { image: CanvasImageSource; aspect: number };
    try {
      loaded = await loadImage(tile.src);
    } catch {
      toasts.show({ topic: "characters", tone: "error", message: "That character didn’t load. Try again." });
      return;
    }
    const id = crypto.randomUUID();
    const at = centerOf(picture);
    const size = initialCharacterSize(loaded.aspect, picture);
    change((d) => addItem(d, layerId, { kind: "character", id, characterId, image: loaded.image, aspect: loaded.aspect, flipped: false, x: at.x, y: at.y, size }));
    setSelectedId(id);
    setTool("characters");
    toasts.clear("characters");
  };
  // Photos of paper drawings (SS-74): the panel's open state. What just happened is a toast (SS-241).
  const [paperOpen, setPaperOpen] = useState(false);
  const uploadPaper = async (file: File) => {
    if (!paperDrawings) return;
    const toasts = toastsForThisPage();
    toasts.clear("paper");
    const outcome = await paperDrawings.upload(file);
    toasts.show({
      topic: "paper",
      tone: outcome === "sent" ? "success" : "error",
      message:
        outcome === "sent"
        ? "Got it! We’ll check it, then you can put it on your page."
        : outcome === "wrong_type"
          ? "That isn’t a photo we can use. Try a photo."
          : outcome === "too_big"
            ? "That photo is too big. Try another one."
            : outcome === "off"
              ? "Photos of paper drawings aren’t open yet."
              : "That didn’t work. Try again.",
    });
  };
  // A checked paper drawing goes on the page like a character: a picture to move and resize, saved into the page's drawing.
  const placePaper = async (paperDrawingId: string, src: string) => {
    if (!picture || layerHidden) return;
    const toasts = toastsForThisPage();
    let loaded: { image: CanvasImageSource; aspect: number };
    try {
      loaded = await loadImage(src);
    } catch {
      toasts.show({ topic: "paper", tone: "error", message: "That picture didn’t load. Try again." });
      return;
    }
    const id = crypto.randomUUID();
    const at = centerOf(picture);
    const size = initialCharacterSize(loaded.aspect, picture);
    change((d) =>
      addItem(d, layerId, { kind: "character", source: "paper", id, characterId: paperDrawingId, image: loaded.image, aspect: loaded.aspect, flipped: false, x: at.x, y: at.y, size }),
    );
    setSelectedId(id);
    setTool("characters");
    toasts.clear("paper");
  };
  const removePaper = async (paperDrawingId: string) => {
    if (!paperDrawings) return;
    const toasts = toastsForThisPage();
    const ok = await paperDrawings.remove(paperDrawingId);
    toasts.show({ topic: "paper", tone: ok ? "success" : "error", message: ok ? "Removed. Pages you put it on keep it." : "That didn’t work. Try again." });
  };
  const saveCharacter = async (area: Box) => {
    if (!characters || !picture || libraryBusy) return;
    const toasts = toastsForThisPage();
    setLibraryBusy(true);
    toasts.clear("characters");
    try {
      // The saved picture underneath is part of what the child sees, so it's part of the character.
      const base = shownPicture ? await loadBase(shownPicture) : undefined;
      const cut = await cutOut(drawing, area, picture, geometry.bleedBox.height, base);
      if (!cut) {
        toasts.show({ topic: "characters", tone: "error", message: "There’s nothing drawn there yet." });
        return;
      }
      const outcome = await characters.save(cut.png);
      toasts.show({
        topic: "characters",
        tone: outcome === "saved" ? "success" : "error",
        message: outcome === "saved" ? "Saved to My characters!" : outcome === "full" ? "Your characters are full. Remove one to save another." : "That didn’t save. Try again.",
      });
    } catch (error) {
      noteActionError(error);
      toasts.show({ topic: "characters", tone: "error", message: "That didn’t save. Try again." });
    } finally {
      setLibraryBusy(false);
      setTool("characters");
    }
  };
  const removeFromLibrary = async (characterId: string) => {
    if (!characters || libraryBusy) return;
    const toasts = toastsForThisPage();
    setLibraryBusy(true);
    try {
      const ok = await characters.remove(characterId);
      toasts.show({ topic: "characters", tone: ok ? "success" : "error", message: ok ? "Removed from My characters. Pages keep it." : "That didn’t work. Try again." });
    } finally {
      setLibraryBusy(false);
    }
  };

  const resize = (factor: number) => {
    if (!selected) return;
    const size =
      selected.kind === "character"
        ? clampCharacterSize(selected.size * factor, selected.aspect)
        : Math.min(MAX_SIZE_IN, Math.max(MIN_SIZE_IN, selected.size * factor));
    change((d) => updatePlaced(d, selected.id, { size }));
  };

  const onDrawingKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if ((e.target as HTMLElement).closest("[contenteditable=true], input, textarea")) return;
    if (drawingLocked) return;
    // Drawing undo: Ctrl/Cmd+Z and Ctrl/Cmd+Shift+Z (the text box has its own).
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "z") {
      e.preventDefault();
      setHistory((h) => (e.shiftKey ? redo(h) : undo(h)));
      return;
    }
    // Arrow keys move the selected shape or sticker.
    const arrows: Record<string, [number, number]> = {
      ArrowLeft: [-1, 0],
      ArrowRight: [1, 0],
      ArrowUp: [0, -1],
      ArrowDown: [0, 1],
    };
    const step = arrows[e.key];
    if (step && selected && (e.target as HTMLElement).dataset.testid === "drawing-canvas") {
      e.preventDefault();
      nudge(step[0], step[1]);
    }
  };

  return (
    <div
      // Beside each other from 1280 px: the page on the left, its helpers on the
      // right. Below that they stack: the page, its helpers, then the rest.
      className={`grid grid-cols-[minmax(0,1fr)] items-start gap-6 ${isSpread ? "xl:grid-cols-[minmax(0,1fr)_340px] xl:grid-rows-[auto_auto_1fr]" : "xl:grid-cols-[minmax(0,784px)_minmax(320px,1fr)] xl:grid-rows-[auto_1fr]"}`}
    >
      <div className="flex min-w-0 flex-col gap-4">
        {abovePage}
        <div
          className="flex flex-col gap-6 md:flex-row md:items-start"
          onKeyDown={onDrawingKeyDown}
        >
          {picture && !drawingLocked ? (
            <ToolRail
              tool={tool}
              color={color}
              onToolChange={(t) => {
                setTool(t);
                if (t !== "shapes" && t !== "stickers") setSelectedId(null);
              }}
              onColorChange={setColor}
              photoOfPaper={paperDrawings ? { open: paperOpen, onToggle: () => setPaperOpen((v) => !v) } : undefined}
            />
          ) : null}
          <div ref={pageColumn} className="flex min-w-0 flex-1 flex-col items-center gap-3">
            {!canWrite || !canDraw ? (
              // SS-87: the part of the page that's someone else's job, said plainly.
              <p className="rounded-full bg-white px-4 py-2 text-[16px] font-bold text-ink">
                {!canWrite && !canDraw
                  ? "Someone else makes this page. You can look at it."
                  : !canWrite
                    ? "You’re drawing this book. Someone else writes the words."
                    : "You’re writing this book. Someone else draws the pictures."}
              </p>
            ) : null}
            <div className="flex items-center gap-2">
              <span className="rounded-full bg-white px-3 py-1.5 text-[14px] font-bold text-ink-muted">
                Layout: {layoutName(layout)}
              </span>
              <button
                type="button"
                aria-label="Undo drawing"
                disabled={!canUndo(history) || drawingLocked}
                onClick={() => setHistory(undo)}
                className="grid h-14 w-14 place-items-center rounded-2xl border-2 border-line bg-white text-ink disabled:opacity-40 focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-teal"
              >
                <svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" aria-hidden="true">
                  <path d="M9 14L4 9l5-5" />
                  <path d="M4 9h10a6 6 0 010 12h-3" />
                </svg>
              </button>
              <button
                type="button"
                aria-label="Redo drawing"
                disabled={!canRedo(history) || drawingLocked}
                onClick={() => setHistory(redo)}
                className="grid h-14 w-14 place-items-center rounded-2xl border-2 border-line bg-white text-ink disabled:opacity-40 focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-teal"
              >
                <svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" aria-hidden="true">
                  <path d="M15 14l5-5-5-5" />
                  <path d="M20 9H10a6 6 0 000 12h3" />
                </svg>
              </button>
            </div>
            {/* The page at trim size. Bleed is drawn but cut off, as it will be in print. */}
            <div
              data-testid="page"
              className="relative bg-white shadow-[0_14px_34px_rgba(30,39,64,.18)]"
              style={{ width: trimWidthIn * pxPerIn, height: geometry.trimBox.height * pxPerIn }}
            >
              <div className="absolute inset-0 overflow-hidden rounded-[6px]">
                <div className="absolute" style={{ left: -BLEED_IN * pxPerIn, top: -BLEED_IN * pxPerIn }}>
                  {picture ? (
                    <>
                      <div
                        data-testid="picture-area"
                        className="absolute grid place-items-center bg-paper-kid text-[16px] font-bold text-ink-muted"
                        style={{
                          left: picture.x * pxPerIn,
                          top: picture.y * pxPerIn,
                          width: picture.width * pxPerIn,
                          height: picture.height * pxPerIn,
                        }}
                      >
                        {itemCount(drawing) === 0 && !openedPictureUrl ? "Draw your picture here" : null}
                      </div>
                      {openedPictureUrl ? (
                        <div
                          className="absolute overflow-hidden"
                          style={{ left: picture.x * pxPerIn, top: picture.y * pxPerIn, width: picture.width * pxPerIn, height: picture.height * pxPerIn }}
                        >
                          {/* The saved print PNG starts at the page's top-left bleed corner, at the page's height: offset it so the picture lines up. */}
                          {/* eslint-disable-next-line @next/next/no-img-element -- a same-origin signed URL; next/image optimisation doesn't run on Workers */}
                          <img
                            src={shownPicture}
                            alt="Your saved picture"
                            data-testid="saved-picture"
                            className="absolute max-w-none"
                            style={{ left: -picture.x * pxPerIn, top: -picture.y * pxPerIn, width: "auto", height: geometry.bleedBox.height * pxPerIn }}
                          />
                        </div>
                      ) : null}
                      <DrawingCanvas
                        box={picture}
                        pxPerIn={pxPerIn}
                        drawing={drawing}
                        activeLayerId={layerId}
                        tool={tool}
                        color={color}
                        selectedId={selected?.id ?? null}
                        disabled={layerHidden || !canDraw}
                        onStroke={(stroke) => change((d) => addItem(d, layerId, stroke))}
                        onPlace={placeCurrent}
                        onFill={(at) => {
                          if (!activeLayer || layerHidden) return;
                          const fill = fillAt(activeLayer, picture, at, color, crypto.randomUUID());
                          if (fill) change((d) => addItem(d, layerId, fill));
                        }}
                        onSelect={setSelectedId}
                        onMove={(id, to) => change((d) => updatePlaced(d, id, clampToBox(to, picture)))}
                        onCutout={(area) => void saveCharacter(area)}
                      />
                      {aiPicture ? (
                        <div
                          className="absolute"
                          style={{ left: picture.x * pxPerIn, top: picture.y * pxPerIn, width: picture.width * pxPerIn, height: picture.height * pxPerIn }}
                        >
                          <AiPictureOverlay imageUrl={aiPicture.imageUrl} label={aiPicture.label} hasDrawing={aiPicture.hasDrawing} busy={aiPicture.busy} onKeepOriginal={aiPicture.onKeepOriginal} />
                        </div>
                      ) : null}
                    </>
                  ) : null}
                  {geometry.gutterX ? (
                    <div
                      aria-hidden="true"
                      className="absolute top-0 w-px bg-ink/20"
                      style={{ left: geometry.gutterX * pxPerIn, height: geometry.bleedBox.height * pxPerIn }}
                    />
                  ) : null}
                </div>
              </div>
              {layerHidden && picture ? (
                <p role="status" className="absolute left-0 right-0 top-2 z-10 mx-auto w-fit rounded-full bg-white px-4 py-2 text-[15px] font-bold text-error shadow">
                  {activeLayer?.name} is hidden. Show it to draw on it.
                </p>
              ) : null}
              {geometry.text ? (
                // Covers the page so the text box sits by bleed-edge coordinates; only the text box takes clicks.
                <div className="pointer-events-none absolute" style={{ left: -BLEED_IN * pxPerIn, top: -BLEED_IN * pxPerIn, right: 0, bottom: 0 }}>
                  <div className="relative h-full w-full">
                    <PageTextBox
                      key={`${layout}-${textVersion}`}
                      box={geometry.text}
                      pxPerIn={fullPxPerIn}
                      scale={pxPerIn / fullPxPerIn}
                      content={content}
                      onChange={setContent}
                      speller={speller}
                      readOnly={!canWrite || wordsLocked}
                      appendRef={textBoxAppend}
                      swapRef={textBoxSwap}
                      setRef={textBoxSet}
                      notesSlot={notesSlot}
                    />
                  </div>
                </div>
              ) : null}
            </div>
            <div ref={setNotesSlot} className="flex w-full flex-col items-center gap-2">
              {geometry.text ? null : (
                <p className="text-center text-[15px] text-ink-muted">This layout is all picture. Your words are kept for when you pick a layout with words.</p>
              )}
            </div>
          </div>
        </div>
        {underPage}
      </div>
      {/* A spread leaves room for one column beside it, so the word helpers go under it. Only the classes change with the layout: moving a panel would lose what it shows. */}
      <div className={`flex min-w-0 flex-wrap items-start gap-4 ${isSpread ? "xl:contents" : "xl:row-span-2"}`}>
        <div className={`${helperColumn} ${isSpread ? "xl:col-start-2 xl:row-span-3 xl:row-start-1" : ""}`}>
          <div className="flex flex-col gap-4" onKeyDown={onDrawingKeyDown}>
            {personalInfo === "showing" ? <PersonalInfoPrompt onDismiss={() => setPersonalInfo("dismissed")} /> : null}
            <aside className="rounded-[20px] bg-white p-[18px]">
              <LayoutPicker
                value={layout}
                // Locked with the words: a restore (SS-76) replaces the layout too.
                disabled={wordsLocked}
                onChange={(next) => {
                  if (wordsLocked) return;
                  setLayout(next);
                  onLayoutChange?.(next);
                }}
              />
            </aside>
            {picture && !drawingLocked && (tool === "shapes" || tool === "stickers") ? (
              <PlacePanel
                tool={tool}
                shape={shape}
                sticker={sticker}
                selected={selected}
                placed={placedOnLayer}
                onSelect={setSelectedId}
                onPickShape={(k) => {
                  setShape(k);
                  place(centerOf(picture), { shape: k });
                }}
                onPickSticker={(k) => {
                  setSticker(k);
                  place(centerOf(picture), { sticker: k });
                }}
                onNudge={nudge}
                onResize={resize}
                onRemove={() => {
                  if (!selected) return;
                  change((d) => removeItem(d, selected.id));
                  setSelectedId(null);
                }}
                onDone={() => setSelectedId(null)}
              />
            ) : null}
            {picture && !drawingLocked && characters ? (
              <CharacterPanel
                tiles={characters.tiles}
                full={characters.full}
                busy={libraryBusy}
                cutting={tool === "cutout"}
                selectedIsCharacter={selected?.kind === "character" && selected.source !== "paper"}
                onPlace={(id) => void placeCharacter(id)}
                onSaveWhole={() => void saveCharacter(picture)}
                onStartCutout={() => {
                  setSelectedId(null);
                  setTool("cutout");
                  clearToasts("characters");
                }}
                onCancelCutout={() => setTool("characters")}
                onRemove={(id) => void removeFromLibrary(id)}
                onNudge={nudge}
                onResize={resize}
                onFlip={() => {
                  if (selected) change((d) => flipCharacter(d, selected.id));
                }}
                onRemoveSelected={() => {
                  if (!selected) return;
                  change((d) => removeItem(d, selected.id));
                  setSelectedId(null);
                }}
                onDone={() => setSelectedId(null)}
              />
            ) : null}
            {picture && !drawingLocked && paperDrawings && paperOpen ? (
              <PaperDrawingPanel
                tiles={paperDrawings.tiles}
                enabled={paperDrawings.enabled}
                step={paperDrawings.step}
                selectedIsPaper={selected?.kind === "character" && selected.source === "paper"}
                onUpload={(file) => void uploadPaper(file)}
                onPlace={(id, src) => void placePaper(id, src)}
                onRemove={(id) => void removePaper(id)}
                onNudge={nudge}
                onResize={resize}
                onRemoveSelected={() => {
                  if (!selected) return;
                  change((d) => removeItem(d, selected.id));
                  setSelectedId(null);
                }}
                onDone={() => setSelectedId(null)}
              />
            ) : null}
            {picture && !drawingLocked && mode === "explorer" ? (
              <LayersPanel
                drawing={drawing}
                activeLayerId={layerId}
                canAdd={canAddLayer(drawing)}
                onSelect={(id) => {
                  setActiveLayerId(id);
                  setSelectedId(null);
                }}
                onToggle={(id, visible) => change((d) => setLayerVisible(d, id, visible))}
                onAdd={() => {
                  const id = crypto.randomUUID();
                  change((d) => addLayer(d, id));
                  setActiveLayerId(id);
                  setSelectedId(null);
                }}
              />
            ) : null}
          </div>
          {pictureHelpers}
        </div>
        {wordHelpers ? <div className={`${helperColumn} ${isSpread ? "xl:col-start-1 xl:row-start-2 xl:grid xl:grid-cols-2 xl:items-start" : ""}`}>{wordHelpers}</div> : null}
      </div>
      {afterPage ? <div className={`flex min-w-0 flex-col gap-6 ${isSpread ? "xl:col-start-1" : ""}`}>{afterPage}</div> : null}
    </div>
  );
}

/** Two columns of helpers where 640 px or more is free, else one under the other. */
const helperColumn = "flex min-w-0 flex-1 basis-[310px] flex-col gap-4";

function centerOf(box: Box): { x: number; y: number } {
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
}

/** Keeps a shape or sticker's center inside the picture, so it can't be lost off the page. */
function clampToBox(at: { x: number; y: number }, box: Box): { x: number; y: number } {
  return {
    x: Math.min(box.x + box.width, Math.max(box.x, at.x)),
    y: Math.min(box.y + box.height, Math.max(box.y, at.y)),
  };
}

function layoutName(layout: LayoutId): string {
  const names: Record<LayoutId, string> = {
    picture_top: "picture on top",
    full_bleed: "full picture",
    text_only: "words only",
    spread: "two-page spread",
  };
  return names[layout];
}
