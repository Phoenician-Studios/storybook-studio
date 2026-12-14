import { Extension } from "@tiptap/core";
import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import { Plugin, PluginKey } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";
import { findMisspellings, type Misspelling } from "./spelling";

/** A misspelled word in the document, with document positions. */
export type DocMisspelling = Misspelling;

interface SpellState {
  readonly flagged: ReadonlySet<string>;
  readonly decorations: DecorationSet;
}

export const spellcheckKey = new PluginKey<SpellState>("gentleSpellcheck");

export const MISSPELLED_CLASS = "gentle-misspelled";

/** Every flagged word in `doc`, in document order. */
export function misspellingsInDoc(doc: ProseMirrorNode, flagged: ReadonlySet<string>): DocMisspelling[] {
  const found: DocMisspelling[] = [];
  doc.descendants((node, pos) => {
    if (!node.isText || !node.text) return;
    for (const m of findMisspellings(node.text, (w) => flagged.has(w))) {
      found.push({ from: pos + m.from, to: pos + m.to, word: m.word });
    }
  });
  return found;
}

function decorate(doc: ProseMirrorNode, flagged: ReadonlySet<string>): DecorationSet {
  const decorations = misspellingsInDoc(doc, flagged).map((m) =>
    Decoration.inline(m.from, m.to, { class: MISSPELLED_CLASS, "data-word": m.word }),
  );
  return DecorationSet.create(doc, decorations);
}

declare module "@tiptap/core" {
  interface Commands<ReturnType> {
    gentleSpellcheck: {
      /** Replace the set of words to underline. Never changes the text. */
      setFlaggedWords: (words: ReadonlySet<string>) => ReturnType;
    };
  }
}

export interface GentleSpellcheckOptions {
  /** Called when the child taps an underlined word. */
  onWordTap: (word: DocMisspelling) => void;
}

/**
 * Underlines words the dictionary doesn't know. It only adds decorations:
 * the document is changed only when the child taps a suggestion.
 */
export const GentleSpellcheck = Extension.create<GentleSpellcheckOptions>({
  name: "gentleSpellcheck",

  addOptions() {
    return { onWordTap: () => undefined };
  },

  addCommands() {
    return {
      setFlaggedWords:
        (words) =>
        ({ tr, dispatch }) => {
          if (dispatch) tr.setMeta(spellcheckKey, words).setMeta("addToHistory", false);
          return true;
        },
    };
  },

  addProseMirrorPlugins() {
    const { onWordTap } = this.options;
    return [
      new Plugin<SpellState>({
        key: spellcheckKey,
        state: {
          init: () => ({ flagged: new Set(), decorations: DecorationSet.empty }),
          apply: (tr, value) => {
            const next = tr.getMeta(spellcheckKey) as ReadonlySet<string> | undefined;
            if (next) return { flagged: next, decorations: decorate(tr.doc, next) };
            if (!tr.docChanged) return value;
            return { flagged: value.flagged, decorations: decorate(tr.doc, value.flagged) };
          },
        },
        props: {
          decorations: (state) => spellcheckKey.getState(state)?.decorations,
          handleClick: (view, pos) => {
            const state = spellcheckKey.getState(view.state);
            if (!state) return false;
            const hit = misspellingsInDoc(view.state.doc, state.flagged).find(
              (m) => pos >= m.from && pos <= m.to,
            );
            if (!hit) return false;
            onWordTap(hit);
            return false;
          },
        },
      }),
    ];
  },
});
