import { BLEED_IN, pageGeometry, type LayoutId, type TrimId } from "@storybook-studio/book-layout";
import { AiHelperLabel } from "@/components/ai/AiHelperLabel";
import type { AiLabelView } from "@/components/ai/types";

/**
 * One page as the preview and flipbook show it (SS-86; the full preview is
 * SS-94). Boxes come from packages/book-layout, as in the editor and print.
 * An AI picture carries the "AI helper" label; the credit line comes from
 * `pageCreditLine` (packages/book-layout) with the page's `usedAiHelpers`
 * from `getBookAiState`, so it says "polished with AI helpers" when Story
 * Coach or the word helper was used on the page, or its picture is an AI
 * version (SS-172: "Keep my drawing" gives the credit back to the child).
 */
export function PagePreview({
  trim,
  layout,
  text,
  picture,
  credit,
  widthPx = 290,
}: {
  trim: TrimId;
  layout: LayoutId;
  text: string;
  picture: { readonly imageUrl: string | null; readonly aiLabel: AiLabelView | null };
  credit: string;
  widthPx?: number;
}) {
  const geometry = pageGeometry(trim, layout);
  const pxPerIn = widthPx / geometry.trimBox.width;
  const at = (box: { x: number; y: number; width: number; height: number }) => ({
    left: (box.x - BLEED_IN) * pxPerIn,
    top: (box.y - BLEED_IN) * pxPerIn,
    width: box.width * pxPerIn,
    height: box.height * pxPerIn,
  });
  return (
    <figure className="m-0 flex flex-col items-center gap-2">
      <div data-testid="preview-page" className="relative overflow-hidden bg-white shadow" style={{ width: widthPx, height: geometry.trimBox.height * pxPerIn }}>
        {geometry.picture ? (
          <div className="absolute" style={at(geometry.picture)}>
            {/* Signed, short-lived URL from our own origin. */}
            {/* eslint-disable-next-line @next/next/no-img-element */}
            {picture.imageUrl ? <img src={picture.imageUrl} alt={picture.aiLabel ? "Picture made with an AI helper" : "The picture on this page"} className="h-full w-full object-cover" /> : null}
            {picture.aiLabel ? <AiHelperLabel label={picture.aiLabel} className="absolute left-1 top-1" /> : null}
          </div>
        ) : null}
        {geometry.text ? (
          <p className="absolute m-0 font-story text-[15px] leading-snug text-ink" style={at(geometry.text)}>
            {text}
          </p>
        ) : null}
      </div>
      {credit ? <figcaption className="text-[13px] text-ink-muted">{credit}</figcaption> : null}
    </figure>
  );
}
