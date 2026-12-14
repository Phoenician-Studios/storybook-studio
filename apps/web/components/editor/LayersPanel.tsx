"use client";

import type { Drawing } from "@/lib/drawing/types";

const button =
  "min-h-12 rounded-[14px] border-2 border-line bg-white px-3 text-[15px] font-bold text-ink disabled:opacity-40 focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-teal";

/** Layers, for Explorer mode only (Junior always draws on one layer). Top layer first. */
export function LayersPanel({
  drawing,
  activeLayerId,
  canAdd,
  onSelect,
  onToggle,
  onAdd,
}: {
  drawing: Drawing;
  activeLayerId: string;
  canAdd: boolean;
  onSelect: (layerId: string) => void;
  onToggle: (layerId: string, visible: boolean) => void;
  onAdd: () => void;
}) {
  return (
    <section aria-labelledby="layers-heading" className="flex w-[320px] flex-col gap-2.5 rounded-[20px] bg-white p-[18px]">
      <h2 id="layers-heading" className="font-story text-[17px] font-semibold">
        Layers
      </h2>
      <ul className="flex list-none flex-col gap-2 p-0">
        {[...drawing.layers].reverse().map((layer) => {
          const active = layer.id === activeLayerId;
          return (
            <li key={layer.id} className="flex gap-2">
              <button
                type="button"
                aria-pressed={active}
                onClick={() => onSelect(layer.id)}
                className={`${button} flex-1 text-left ${active ? "border-teal bg-teal-soft" : ""}`}
              >
                {layer.name}
                {active ? " (drawing here)" : ""}
              </button>
              <button
                type="button"
                aria-label={`${layer.visible ? "Hide" : "Show"} ${layer.name}`}
                aria-pressed={!layer.visible}
                onClick={() => onToggle(layer.id, !layer.visible)}
                className={button}
              >
                {layer.visible ? "Hide" : "Show"}
              </button>
            </li>
          );
        })}
      </ul>
      <button type="button" disabled={!canAdd} onClick={onAdd} className={button}>
        Add a layer
      </button>
      <p className="text-[13px] text-ink-muted">Hidden layers don&apos;t print.</p>
    </section>
  );
}
