import type { KeepsakePage, LayoutId } from "@storybook-studio/book-layout";
import type { AiLabelView } from "@/components/ai/types";

// What the flipbook (SS-94) gets for each printed page, in print order
// (`printOrder` in packages/book-layout). Built on the server with signed,
// short-lived image URLs; the flipbook only shows it and never changes it.

/** The keepsake pages, as `planInterior` names them. */
export type KeepsakeKind = KeepsakePage["kind"];

export type FlipbookPageView =
  | {
      readonly number: number;
      readonly kind: "story";
      /** The story page this printed page shows (both halves of a spread name the same one). */
      readonly pageId: string;
      readonly layout: LayoutId;
      /** All of the page, or one half of a spread. */
      readonly part: "whole" | "left" | "right";
      readonly text: string;
      /** The picture shown on the page (trim plus bleed, as exported for print), or null while it has none. */
      readonly imageUrl: string | null;
      /** Set when the picture is an AI version: it then carries the "AI helper" label. */
      readonly aiLabel: AiLabelView | null;
    }
  | {
      readonly number: number;
      readonly kind: "keepsake";
      readonly keepsake: KeepsakeKind;
      /** Null until the book has what the page needs (its credits, its finished date). */
      readonly content: KeepsakePage | null;
    }
  | {
      readonly number: number;
      readonly kind: "original_art";
      /** Which page of the "Original art" spread (SS-131): the left one carries the heading. */
      readonly side: "left" | "right";
      /** The kept originals on this page, in reading order, each with the story page it belongs to. */
      readonly drawings: readonly { readonly page: number; readonly imageUrl: string | null }[];
    }
  | { readonly number: number; readonly kind: "blank" };
