"use client";

import { layoutIds, type LayoutId } from "@storybook-studio/book-layout";

export const layoutLabels: Readonly<Record<LayoutId, string>> = {
  picture_top: "Picture on top, words below",
  full_bleed: "Full picture",
  text_only: "Words only",
  spread: "Two-page spread",
};

// Order follows the Editor mockup.
const order: readonly LayoutId[] = ["picture_top", "full_bleed", "text_only", "spread"];

function Thumb({ layout }: { layout: LayoutId }) {
  const fill = "bg-current opacity-60 rounded-[4px]";
  switch (layout) {
    case "picture_top":
      return (
        <span className="flex h-full w-full flex-col gap-1">
          <span className={`${fill} h-3/5`} />
          <span className={`${fill} h-1.5 opacity-40`} />
        </span>
      );
    case "full_bleed":
      return <span className={`${fill} block h-full w-full`} />;
    case "text_only":
      return (
        <span className="flex h-full w-full flex-col justify-center gap-1.5">
          <span className={`${fill} h-1.5 w-full opacity-40`} />
          <span className={`${fill} h-1.5 w-4/5 opacity-40`} />
          <span className={`${fill} h-1.5 w-11/12 opacity-40`} />
        </span>
      );
    case "spread":
      return (
        <span className="flex h-full w-full gap-0.5">
          <span className={`${fill} flex-1`} />
          <span className={`${fill} flex-1`} />
        </span>
      );
  }
}

/** Picks one of the four page layouts. Kid-sized: every button is at least 56 px tall. */
export function LayoutPicker({
  value,
  onChange,
  disabled = false,
}: {
  value: LayoutId;
  onChange: (layout: LayoutId) => void;
  /** While the page is locked (a restore or a suggestion's words going in). */
  disabled?: boolean;
}) {
  if (order.length !== layoutIds.length) throw new Error("LayoutPicker is missing a layout");
  return (
    <section aria-labelledby="layout-picker-heading" className="flex flex-col gap-2.5">
      <h2 id="layout-picker-heading" className="font-story text-[17px] font-semibold">
        Page layout
      </h2>
      <div className="grid grid-cols-4 gap-2">
        {order.map((layout) => {
          const selected = layout === value;
          return (
            <button
              key={layout}
              type="button"
              aria-label={layoutLabels[layout]}
              aria-pressed={selected}
              disabled={disabled}
              onClick={() => onChange(layout)}
              className={`h-[62px] min-w-[56px] rounded-[14px] p-2 focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-teal disabled:opacity-60 ${
                selected
                  ? "border-[3px] border-teal bg-teal-soft text-teal"
                  : "border-2 border-line bg-white text-sand"
              }`}
            >
              <Thumb layout={layout} />
            </button>
          );
        })}
      </div>
    </section>
  );
}
