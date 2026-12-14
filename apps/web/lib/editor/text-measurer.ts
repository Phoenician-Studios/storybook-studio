import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import { fitsHeight } from "./overflow";

/**
 * Measures page text in a hidden copy of the text box (same width and type)
 * before an edit is accepted. The component attaches its elements once mounted.
 */
export class TextMeasurer {
  private frame: HTMLElement | null = null;
  private copy: HTMLElement | null = null;

  attach(frame: HTMLElement | null, copy: HTMLElement | null): void {
    this.frame = frame;
    this.copy = copy;
  }

  /** Height of the text box, in px. Unbounded until mounted. */
  boxHeight(): number {
    return this.frame ? this.frame.clientHeight : Number.POSITIVE_INFINITY;
  }

  /**
   * Rendered height of `doc` in the text box, in px. 0 until mounted.
   * Measured every time, never cached: fonts loading or the box changing
   * would make a cached height wrong.
   */
  heightOf(doc: ProseMirrorNode): number {
    const { copy } = this;
    if (!copy) return 0;
    const paragraphs: HTMLElement[] = [];
    doc.forEach((block) => {
      const p = copy.ownerDocument.createElement("p");
      if (block.textContent) p.textContent = block.textContent;
      else p.appendChild(copy.ownerDocument.createElement("br"));
      paragraphs.push(p);
    });
    copy.replaceChildren(...paragraphs);
    return copy.scrollHeight;
  }

  /** Whether `doc` fits the box. */
  fits(doc: ProseMirrorNode): boolean {
    return fitsHeight(this.heightOf(doc), this.boxHeight());
  }
}
