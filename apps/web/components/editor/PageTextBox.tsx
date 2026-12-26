"use client";

import Document from "@tiptap/extension-document";
import Paragraph from "@tiptap/extension-paragraph";
import Text from "@tiptap/extension-text";
import { Placeholder, UndoRedo } from "@tiptap/extensions";
import type { Transaction } from "@tiptap/pm/state";
import { EditorContent, useEditor, type Editor, type JSONContent } from "@tiptap/react";
import { PAGE_TEXT, type Box } from "@storybook-studio/book-layout";
import { useEffect, useRef, useState, type RefObject } from "react";
import { createPortal } from "react-dom";
import { FitToBox } from "@/lib/editor/fit-extension";
import { TextMeasurer } from "@/lib/editor/text-measurer";
import { GentleSpellcheck, misspellingsInDoc, spellcheckKey, type DocMisspelling } from "@/lib/editor/spellcheck-extension";
import { textToContent } from "@/lib/editor/plainText";
import type { Speller } from "@/lib/editor/speller";
import { wordsIn } from "@/lib/editor/spelling";
import { appendWords, maxPageTextLength } from "@/lib/voice/wav";
import { WordHelper } from "./WordHelper";

/** Adds words after the text box's words as an edit; false when it can't (read only, too long, or they don't fit the box). With `checkOnly`, only says whether it could. */
export type AppendToTextBox = (words: string, checkOnly?: boolean) => boolean;

/** Swaps the first whole-word `from` for `to` as an edit; false when nothing changed (read only, the word is gone, or it doesn't fit). */
export type SwapInTextBox = (from: string, to: string) => boolean;

/** Puts new words in place of all of this box's, as an edit; false when nothing changed (read only, or they don't fit). With `checkOnly`, only says whether it could. */
export type SetInTextBox = (words: string, checkOnly?: boolean) => boolean;

const SPELLCHECK_DELAY_MS = 400;

/** Whether the editor would take the edit and change its words: it goes through the fit-to-box guard, and is never applied. */
function wouldTake(editor: Editor, edit: Transaction): boolean {
  return editor.state.applyTransaction(edit).transactions.length > 0 && !edit.doc.eq(editor.state.doc);
}

/**
 * Turns off everything in the browser that could change the child's words or
 * send them away: built-in spellcheck (some browsers check in the cloud),
 * autocorrect, autocapitalize, autocomplete and the Grammarly extension.
 */
export const editorAttributes = {
  spellcheck: "false",
  autocorrect: "off",
  autocapitalize: "off",
  autocomplete: "off",
  "data-gramm": "false",
  "data-gramm_editor": "false",
  "data-enable-grammarly": "false",
  "aria-label": "Words for this page",
  "aria-multiline": "true",
  role: "textbox",
} as const;

interface Hint {
  readonly target: DocMisspelling;
  readonly suggestions: readonly string[];
}

/**
 * The words of one page, inside the layout's text box. Text can't grow past
 * the box, so it always stays inside the print-safe area.
 */
export function PageTextBox({
  box,
  pxPerIn,
  scale = 1,
  content,
  onChange,
  speller,
  readOnly = false,
  appendRef,
  swapRef,
  setRef,
  notesSlot,
}: {
  /** The layout's text box, in inches from the page's bleed edge. */
  box: Box;
  /** The size the words are laid out and measured at. */
  pxPerIn: number;
  /**
   * How much smaller the box is drawn, on a narrow screen (SS-246). The words
   * are laid out at `pxPerIn` whatever the window, then scaled, so the lines
   * break and "This page is full" shows at the same word on every device.
   */
  scale?: number;
  content: JSONContent | undefined;
  onChange: (content: JSONContent) => void;
  speller: Speller;
  /** Words someone else writes on this page (SS-87): shown, not changeable. */
  readOnly?: boolean;
  /**
   * Filled with this box's appender (voice typing, SS-72): dictated words go
   * in as an ordinary edit, so the fit-to-box guard refuses them exactly as
   * it refuses typing that wouldn't fit (Codex, PR #92).
   */
  appendRef?: RefObject<AppendToTextBox | null>;
  /**
   * Filled with this box's word swapper (the word helper, SS-78). Called
   * only from the child's tap on "Use": the swap is an ordinary edit, so the
   * fit-to-box guard can refuse it and undo takes it back.
   */
  swapRef?: RefObject<SwapInTextBox | null>;
  /** Filled with this box's setter (a parent's new version of the page, SS-238). Called only from the parent's tap. */
  setRef?: RefObject<SetInTextBox | null>;
  /** Where "This page is full" and the spelling hints show: under the page, in the normal flow, so they never cover what comes next. */
  notesSlot: HTMLElement | null;
}) {
  const [measurer] = useState(() => new TextMeasurer());
  const frame = useRef<HTMLDivElement>(null);
  const copy = useRef<HTMLDivElement>(null);
  useEffect(() => measurer.attach(frame.current, copy.current), [measurer]);
  const ignored = useRef(new Set<string>());
  const spellerRef = useRef(speller);
  const onChangeRef = useRef(onChange);
  // Two reasons for "This page is full", kept apart so one can't clear the other (SS-183):
  // an edit was refused (the words that stayed fit, so a re-measure would hide it), or
  // the text overflows after a layout change. A refusal lasts until the next accepted
  // edit or until the layout really changes.
  const [refused, setRefused] = useState(false);
  const [overflowing, setOverflowing] = useState(false);
  const full = refused || overflowing;
  const layout = `${box.width}x${box.height}@${pxPerIn}`;
  const [refusalLayout, setRefusalLayout] = useState(layout);
  if (layout !== refusalLayout) {
    // Cleared in the render that changes the layout, so a refusal made after it stays.
    setRefusalLayout(layout);
    setRefused(false);
  }
  const [flaggedCount, setFlaggedCount] = useState(0);
  const [hint, setHint] = useState<Hint | null>(null);

  useEffect(() => {
    spellerRef.current = speller;
    onChangeRef.current = onChange;
  });

  // A tapped word (from the editor or the "Spelling hints" button) opens the helper.
  const [tapped, setTapped] = useState<DocMisspelling | null>(null);
  useEffect(() => {
    if (!tapped) return;
    let cancelled = false;
    void (async () => {
      const suggestions = (await spellerRef.current?.suggest(tapped.word)) ?? [];
      if (!cancelled) setHint({ target: tapped, suggestions });
    })();
    return () => {
      cancelled = true;
    };
  }, [tapped]);

  const editor = useEditor({
    immediatelyRender: false,
    editable: !readOnly,
    extensions: [
      Document,
      Paragraph,
      Text,
      UndoRedo,
      Placeholder.configure({ placeholder: "Write your story here" }),
      GentleSpellcheck.configure({ onWordTap: setTapped }),
      FitToBox.configure({
        heightOf: (doc) => measurer.heightOf(doc),
        boxHeight: () => measurer.boxHeight(),
        onRefused: () => setRefused(true),
      }),
    ],
    content: content ?? "",
    editorProps: { attributes: { ...editorAttributes, class: "story-text outline-none" } },
    onUpdate: ({ editor: e }) => {
      // Any edit can move or remove the word a hint points at: close it.
      setHint(null);
      setTapped(null);
      setRefused(false);
      setOverflowing(!measurer.fits(e.state.doc));
      onChangeRef.current(e.getJSON());
    },
  });

  // Check spelling a moment after typing stops. Results only add underlines.
  const text = useEditorText(editor);
  useEffect(() => {
    editor?.setEditable(!readOnly);
  }, [editor, readOnly]);

  useEffect(() => {
    if (!editor) return;
    const timer = setTimeout(async () => {
      const unique = [...new Set(wordsIn(text).map((w) => w.word))];
      const misspelled = await speller.misspelled(unique);
      if (editor.isDestroyed) return;
      const flagged = new Set(misspelled.filter((w) => !ignored.current.has(w)));
      editor.commands.setFlaggedWords(flagged);
      setFlaggedCount(misspellingsInDoc(editor.state.doc, flagged).length);
    }, SPELLCHECK_DELAY_MS);
    return () => clearTimeout(timer);
  }, [editor, speller, text]);

  useEffect(() => {
    if (!appendRef) return;
    appendRef.current = (words, checkOnly = false) => {
      if (!editor || editor.isDestroyed || readOnly) return false;
      const existing = editor.getText({ blockSeparator: "\n" });
      const combined = appendWords(existing, words);
      if (combined.length > maxPageTextLength || combined === existing) return false;
      // Only ever add after the words: a page of only spaces keeps them and gets the new words after.
      const addition = combined.startsWith(existing) ? combined.slice(existing.length) : (existing.length > 0 ? " " : "") + words.trim();
      const before = editor.state.doc;
      if (checkOnly) return wouldTake(editor, editor.state.tr.insertText(addition, before.content.size - 1));
      editor.chain().insertContentAt(before.content.size - 1, { type: "text", text: addition }).run();
      // The fit-to-box guard drops an edit that wouldn't fit: then nothing changed.
      return !editor.state.doc.eq(before);
    };
    return () => {
      appendRef.current = null;
    };
  }, [appendRef, editor, readOnly]);

  useEffect(() => {
    if (!swapRef) return;
    swapRef.current = (from, to) => {
      if (!editor || editor.isDestroyed || readOnly) return false;
      const before = editor.state.doc;
      const target = misspellingsInDoc(before, new Set([from]))[0];
      if (target === undefined) return false;
      if (before.textBetween(0, before.content.size, "\n").length - from.length + to.length > maxPageTextLength) return false;
      editor.chain().insertContentAt({ from: target.from, to: target.to }, to).run();
      // The fit-to-box guard drops an edit that wouldn't fit: then nothing changed.
      return !editor.state.doc.eq(before);
    };
    return () => {
      swapRef.current = null;
    };
  }, [swapRef, editor, readOnly]);

  useEffect(() => {
    if (!setRef) return;
    setRef.current = (words, checkOnly = false) => {
      if (!editor || editor.isDestroyed || readOnly || words.length > maxPageTextLength) return false;
      const before = editor.state.doc;
      if (checkOnly) return wouldTake(editor, editor.state.tr.replaceWith(0, before.content.size, editor.schema.nodeFromJSON(textToContent(words)).content));
      editor.chain().setContent(textToContent(words), { emitUpdate: true }).run();
      // The fit-to-box guard drops an edit that wouldn't fit: then nothing changed.
      return !editor.state.doc.eq(before);
    };
    return () => {
      setRef.current = null;
    };
  }, [setRef, editor, readOnly]);

  // Switching to a smaller layout can leave text overflowing: say so, but keep every word.
  useEffect(() => {
    if (!editor) return;
    // Only the overflow state: a refusal stays shown, whenever this frame runs.
    const id = requestAnimationFrame(() => setOverflowing(!measurer.fits(editor.state.doc)));
    return () => cancelAnimationFrame(id);
  }, [editor, measurer, layout]);

  const closeHint = () => {
    setHint(null);
    setTapped(null);
    editor?.commands.focus();
  };

  const useSuggestion = (replacement: string) => {
    // Someone else writes these words (SS-87): commands would still change them.
    if (!editor || !hint || readOnly) return;
    const { from, to, word } = hint.target;
    // Only replace if the word is still where it was when the child tapped it.
    const inBounds = from >= 0 && to <= editor.state.doc.content.size && from < to;
    if (inBounds && editor.state.doc.textBetween(from, to) === word) {
      editor.chain().insertContentAt({ from, to }, replacement).run();
    }
    closeHint();
  };

  const keepWord = () => {
    if (!editor || !hint) return;
    ignored.current.add(hint.target.word);
    const flagged = new Set(spellcheckKey.getState(editor.state)?.flagged);
    flagged.delete(hint.target.word);
    editor.commands.setFlaggedWords(flagged);
    setFlaggedCount(misspellingsInDoc(editor.state.doc, flagged).length);
    closeHint();
  };

  const firstFlagged = () => {
    if (!editor) return undefined;
    const flagged = spellcheckKey.getState(editor.state)?.flagged ?? new Set<string>();
    return misspellingsInDoc(editor.state.doc, flagged)[0];
  };

  return (
    <>
      <div
        ref={frame}
        data-testid="page-text-box"
        className="pointer-events-auto absolute overflow-hidden"
        style={{
          left: box.x * pxPerIn * scale,
          top: box.y * pxPerIn * scale,
          transform: scale === 1 ? undefined : `scale(${scale})`,
          transformOrigin: "top left",
          width: box.width * pxPerIn,
          height: box.height * pxPerIn,
          fontSize: PAGE_TEXT.fontSizeIn * pxPerIn,
          lineHeight: PAGE_TEXT.lineHeight,
        }}
      >
        <EditorContent editor={editor} className="h-full" />
        {/* A hidden copy, same width and type, for measuring text before it's accepted. */}
        <div
          ref={copy}
          aria-hidden="true"
          data-testid="page-text-measure"
          className="story-text pointer-events-none invisible absolute left-0 top-0 w-full"
          // Same wrapping rules ProseMirror gives the editor, so both break lines alike.
          style={{ height: "auto", whiteSpace: "break-spaces", overflowWrap: "break-word", fontVariantLigatures: "none" }}
        />
      </div>
      {notesSlot
        ? createPortal(
            <>
              <p aria-live="polite" className="text-[15px] font-bold text-error">
                {full ? "This page is full. Make it shorter or pick the “Words only” layout." : ""}
              </p>
              {flaggedCount > 0 && !hint && !readOnly ? (
                <button
                  type="button"
                  onClick={() => {
                    const target = firstFlagged();
                    if (target) setTapped(target);
                  }}
                  className="min-h-[48px] rounded-full border-2 border-line bg-white px-4 text-[15px] font-bold text-ink focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-teal"
                >
                  Spelling hints ({flaggedCount})
                </button>
              ) : null}
              {hint && !readOnly ? (
                <WordHelper word={hint.target.word} suggestions={hint.suggestions} onUse={useSuggestion} onKeep={keepWord} />
              ) : null}
            </>,
            notesSlot,
          )
        : null}
    </>
  );
}

/** The editor's plain text, updated on every change. */
function useEditorText(editor: Editor | null): string {
  const [text, setText] = useState("");
  useEffect(() => {
    if (!editor) return;
    const update = () => setText(editor.getText());
    update();
    editor.on("update", update);
    return () => {
      editor.off("update", update);
    };
  }, [editor]);
  return text;
}
