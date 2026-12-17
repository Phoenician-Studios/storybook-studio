import { isPlaced, MAX_LAYERS, type Drawing, type Item, type Layer, type PlacedItem } from "./types";

/** Pure edits. Each returns a new drawing and leaves the old one untouched (for undo). */

export function addItem(drawing: Drawing, layerId: string, item: Item): Drawing {
  return mapLayer(drawing, layerId, (layer) => ({ ...layer, items: [...layer.items, item] }));
}

export function updatePlaced(drawing: Drawing, itemId: string, patch: Partial<Pick<PlacedItem, "x" | "y" | "size">>): Drawing {
  return mapItems(drawing, (item) => (item.id === itemId && isPlaced(item) ? { ...item, ...patch } : item));
}

/** Mirror a placed character left to right (SS-75). Anything else is left as it is. */
export function flipCharacter(drawing: Drawing, itemId: string): Drawing {
  return mapItems(drawing, (item) => (item.id === itemId && item.kind === "character" ? { ...item, flipped: !item.flipped } : item));
}

export function removeItem(drawing: Drawing, itemId: string): Drawing {
  return {
    layers: drawing.layers.map((layer) =>
      layer.items.some((i) => i.id === itemId) ? { ...layer, items: layer.items.filter((i) => i.id !== itemId) } : layer,
    ),
  };
}

export function findItem(drawing: Drawing, itemId: string): Item | undefined {
  for (const layer of drawing.layers) {
    const found = layer.items.find((i) => i.id === itemId);
    if (found) return found;
  }
  return undefined;
}

export function canAddLayer(drawing: Drawing): boolean {
  return drawing.layers.length < MAX_LAYERS;
}

/** Adds a layer on top. Returns the same drawing at the limit. */
export function addLayer(drawing: Drawing, id: string): Drawing {
  if (!canAddLayer(drawing)) return drawing;
  const name = `Layer ${drawing.layers.length + 1}`;
  return { layers: [...drawing.layers, { id, name, visible: true, items: [] }] };
}

export function setLayerVisible(drawing: Drawing, layerId: string, visible: boolean): Drawing {
  return mapLayer(drawing, layerId, (layer) => ({ ...layer, visible }));
}

/** Marks on the page, across every layer (for the canvas's label). */
export function itemCount(drawing: Drawing): number {
  return drawing.layers.reduce((n, layer) => n + layer.items.length, 0);
}

function mapLayer(drawing: Drawing, layerId: string, change: (layer: Layer) => Layer): Drawing {
  if (!drawing.layers.some((l) => l.id === layerId)) return drawing;
  return { layers: drawing.layers.map((layer) => (layer.id === layerId ? change(layer) : layer)) };
}

function mapItems(drawing: Drawing, change: (item: Item) => Item): Drawing {
  return { layers: drawing.layers.map((layer) => ({ ...layer, items: layer.items.map(change) })) };
}
