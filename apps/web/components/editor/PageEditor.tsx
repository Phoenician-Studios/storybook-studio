"use client";

import { BLEED_IN, pageGeometry, type LayoutId, type TrimId } from "@storybook-studio/book-layout";
import type { JSONContent } from "@tiptap/react";
import { useState } from "react";
import type { Speller } from "@/lib/editor/speller";
import { browserSpeller } from "@/lib/editor/worker-speller";
import { LayoutPicker } from "./LayoutPicker";
import { PageTextBox } from "./PageTextBox";

const SINGLE_PAGE_WIDTH_PX = 640;
const SPREAD_WIDTH_PX = 1000;

/**
 * One page of the book: its layout and its words. Nothing is saved yet:
 * saving pages waits for child profiles and consent (Wave 2 of the plan), so
 * the words live only in this browser tab.
 */
export function PageEditor({
  trim,
  initialLayout = "picture_top",
  speller: providedSpeller,
}: {
  trim: TrimId;
  initialLayout?: LayoutId;
  /** Tests pass a speller; the app uses the dictionary in a web worker. */
  speller?: Speller;
}) {
  const [layout, setLayout] = useState<LayoutId>(initialLayout);
  const [content, setContent] = useState<JSONContent | undefined>(undefined);
  const speller = providedSpeller ?? browserSpeller;

  const geometry = pageGeometry(trim, layout);
  const trimWidthIn = geometry.trimBox.width;
  const pxPerIn = (geometry.pageCount === 2 ? SPREAD_WIDTH_PX : SINGLE_PAGE_WIDTH_PX) / trimWidthIn;

  return (
    <div className="flex flex-wrap items-start gap-8">
      <div className="flex flex-col items-center gap-3 pb-40">
        <span className="rounded-full bg-white px-3 py-1.5 text-[14px] font-bold text-ink-muted">
          Layout: {layoutName(layout)}
        </span>
        {/* The page at trim size. Bleed is drawn but cut off, as it will be in print. */}
        <div
          data-testid="page"
          className="relative bg-white shadow-[0_14px_34px_rgba(30,39,64,.18)]"
          style={{ width: trimWidthIn * pxPerIn, height: geometry.trimBox.height * pxPerIn }}
        >
          <div className="absolute inset-0 overflow-hidden rounded-[6px]">
            <div className="absolute" style={{ left: -BLEED_IN * pxPerIn, top: -BLEED_IN * pxPerIn }}>
              {geometry.picture ? (
                <div
                  data-testid="picture-area"
                  className="absolute grid place-items-center bg-paper-kid text-[16px] font-bold text-ink-muted"
                  style={{
                    left: geometry.picture.x * pxPerIn,
                    top: geometry.picture.y * pxPerIn,
                    width: geometry.picture.width * pxPerIn,
                    height: geometry.picture.height * pxPerIn,
                  }}
                >
                  Your drawing goes here
                </div>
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
          {geometry.text ? (
            <div className="absolute" style={{ left: -BLEED_IN * pxPerIn, top: -BLEED_IN * pxPerIn, right: 0, bottom: 0 }}>
              <div className="relative h-full w-full">
                <PageTextBox
                  key={layout}
                  box={geometry.text}
                  pxPerIn={pxPerIn}
                  content={content}
                  onChange={setContent}
                  speller={speller}
                />
              </div>
            </div>
          ) : (
            <p className="absolute left-0 right-0 top-full mt-3 text-center text-[15px] text-ink-muted">
              This layout is all picture. Your words are kept for when you pick a layout with words.
            </p>
          )}
        </div>
      </div>
      <aside className="w-[320px] rounded-[20px] bg-white p-[18px]">
        <LayoutPicker value={layout} onChange={setLayout} />
      </aside>
    </div>
  );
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
