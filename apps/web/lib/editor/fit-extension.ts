import { Extension } from "@tiptap/core";
import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import { Plugin, PluginKey } from "@tiptap/pm/state";
import { blocksEdit } from "./overflow";

export interface FitToBoxOptions {
  /** Rendered height of `doc` in the text box, in px. */
  heightOf: (doc: ProseMirrorNode) => number;
  /** Height of the text box, in px. */
  boxHeight: () => number;
  /** Called when an edit is refused because it wouldn't fit. */
  onRefused: () => void;
}

const key = new PluginKey("fitToBox");

/**
 * Refuses any edit that would make the text grow past its box, before it is
 * applied: the cursor, the rest of the text and the undo history stay as they
 * were. This keeps the words inside the print-safe area.
 */
export const FitToBox = Extension.create<FitToBoxOptions>({
  name: "fitToBox",

  addOptions() {
    return { heightOf: () => 0, boxHeight: () => Number.POSITIVE_INFINITY, onRefused: () => undefined };
  },

  addProseMirrorPlugins() {
    const { heightOf, boxHeight, onRefused } = this.options;
    return [
      new Plugin({
        key,
        filterTransaction: (tr, state) => {
          if (!tr.docChanged) return true;
          const blocked = blocksEdit({
            boxHeight: boxHeight(),
            previousHeight: heightOf(state.doc),
            height: heightOf(tr.doc),
          });
          if (blocked) onRefused();
          return !blocked;
        },
      }),
    ];
  },
});
