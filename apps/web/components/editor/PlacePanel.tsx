"use client";

import { shapeLabels, stickerLabels } from "@/lib/drawing/shapes";
import { shapeKinds, stickerKinds, type PlacedItem, type ShapeKind, type StickerKind } from "@/lib/drawing/types";

const button =
  "min-h-12 rounded-[14px] border-2 border-line bg-white px-3 text-[15px] font-bold text-ink focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-teal";

/**
 * Places shapes and stickers without freehand drawing: pick one to put it in
 * the middle of the picture (or tap the picture to put it there), then move,
 * resize or remove it with these buttons or the arrow keys. This is the
 * canvas's accessible alternative to drawing by hand.
 */
export function PlacePanel({
  tool,
  shape,
  sticker,
  selected,
  placed,
  onSelect,
  onPickShape,
  onPickSticker,
  onNudge,
  onResize,
  onRemove,
  onDone,
}: {
  tool: "shapes" | "stickers";
  shape: ShapeKind;
  sticker: StickerKind;
  selected: PlacedItem | undefined;
  /** The shapes and stickers on the layer being drawn on, oldest first. */
  placed: readonly PlacedItem[];
  onSelect: (itemId: string) => void;
  onPickShape: (shape: ShapeKind) => void;
  onPickSticker: (sticker: StickerKind) => void;
  onNudge: (dx: number, dy: number) => void;
  onResize: (factor: number) => void;
  onRemove: () => void;
  onDone: () => void;
}) {
  const options =
    tool === "shapes"
      ? shapeKinds.map((k) => ({ key: k, label: shapeLabels[k], picked: k === shape, pick: () => onPickShape(k) }))
      : stickerKinds.map((k) => ({ key: k, label: stickerLabels[k], picked: k === sticker, pick: () => onPickSticker(k) }));

  return (
    <section aria-label={tool === "shapes" ? "Shapes" : "Stickers"} className="flex w-[320px] flex-col gap-3 rounded-[20px] bg-white p-[18px]">
      <h2 className="font-story text-[17px] font-semibold">{tool === "shapes" ? "Add a shape" : "Add a sticker"}</h2>
      <div className="grid grid-cols-3 gap-2">
        {options.map((o) => (
          <button key={o.key} type="button" aria-label={`Add ${o.label.toLowerCase()}`} aria-pressed={o.picked} onClick={o.pick} className={`${button} ${o.picked ? "border-teal bg-teal-soft" : ""}`}>
            {o.label}
          </button>
        ))}
      </div>
      <p className="text-[14px] text-ink-muted">Pick one to add it, or tap your picture where it should go.</p>

      {placed.length > 0 ? (
        <div role="group" aria-label="On your picture" className="flex flex-col gap-2 border-t border-line pt-3">
          <h3 className="text-[15px] font-bold">On your picture</h3>
          <div className="flex flex-wrap gap-2">
            {placedNames(placed).map(({ item, name }) => (
              <button
                key={item.id}
                type="button"
                aria-pressed={item.id === selected?.id}
                onClick={() => onSelect(item.id)}
                className={`${button} ${item.id === selected?.id ? "border-teal bg-teal-soft" : ""}`}
              >
                {name}
              </button>
            ))}
          </div>
        </div>
      ) : null}

      {selected ? <PlacedControls onNudge={onNudge} onResize={onResize} onRemove={onRemove} onDone={onDone} /> : null}
    </section>
  );
}

/**
 * Move, resize, remove (and, for a character, flip) the selected shape,
 * sticker or character: the buttons that make the canvas usable without
 * dragging. Kid-sized, 48 px targets.
 */
export function PlacedControls({
  onNudge,
  onResize,
  onRemove,
  onDone,
  onFlip,
}: {
  onNudge: (dx: number, dy: number) => void;
  onResize: (factor: number) => void;
  onRemove: () => void;
  onDone: () => void;
  /** Characters only (SS-75): mirror it left to right. */
  onFlip?: () => void;
}) {
  return (
    <div role="group" aria-label="Change the selected one" className="flex flex-col gap-2 border-t border-line pt-3">
      <div className="grid grid-cols-4 gap-2">
        <button type="button" aria-label="Move left" onClick={() => onNudge(-1, 0)} className={button}>←</button>
        <button type="button" aria-label="Move up" onClick={() => onNudge(0, -1)} className={button}>↑</button>
        <button type="button" aria-label="Move down" onClick={() => onNudge(0, 1)} className={button}>↓</button>
        <button type="button" aria-label="Move right" onClick={() => onNudge(1, 0)} className={button}>→</button>
      </div>
      <div className="grid grid-cols-2 gap-2">
        <button type="button" onClick={() => onResize(1.25)} className={button}>Bigger</button>
        <button type="button" onClick={() => onResize(0.8)} className={button}>Smaller</button>
        {onFlip ? (
          <button type="button" onClick={onFlip} className={`${button} col-span-2`}>
            Flip
          </button>
        ) : null}
        <button type="button" onClick={onRemove} className={button}>Remove</button>
        <button type="button" onClick={onDone} className={button}>Done</button>
      </div>
    </div>
  );
}

/** "Sun", "Star", "Sun 2": names to pick placed items by, in the order they were added. */
export function placedNames(placed: readonly PlacedItem[]): { item: PlacedItem; name: string }[] {
  const counts = new Map<string, number>();
  return placed.map((item) => {
    const base = item.kind === "shape" ? shapeLabels[item.shape] : item.kind === "sticker" ? stickerLabels[item.sticker] : "Character";
    const n = (counts.get(base) ?? 0) + 1;
    counts.set(base, n);
    return { item, name: n === 1 ? base : `${base} ${n}` };
  });
}
