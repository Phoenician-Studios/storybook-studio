import { describe, expect, it } from "vitest";
import { cutoutBox } from "@/components/editor/DrawingCanvas";
import { topPlacedAt } from "@/components/editor/DrawingCanvas";
import { CHARACTER_PX_PER_IN, characterPxPerIn, MAX_CHARACTER_PX, opaqueBounds } from "./character";
import { addItem, flipCharacter, updatePlaced } from "./edit";
import { renderItem, type DrawingContext } from "./render";
import { emptyDrawing, halfExtents, isPlaced, type CharacterItem } from "./types";

// The character library's drawing side (SS-75): a placed character, flipping
// it, hit-testing by its own shape, and cutting part of the picture out.
// Synthetic pictures only.

const image = { width: 200, height: 300, synthetic: true } as unknown as CanvasImageSource;
const hero = (overrides: Partial<CharacterItem> = {}): CharacterItem => ({
  kind: "character",
  id: "c1",
  characterId: "character-1",
  image,
  aspect: 1.5,
  flipped: false,
  x: 3,
  y: 3,
  size: 2,
  ...overrides,
});

function recorder() {
  const calls: string[] = [];
  const record =
    (name: string) =>
    (...args: unknown[]) => {
      calls.push(`${name}(${args.map((a) => (typeof a === "number" ? +a.toFixed(4) : typeof a === "object" ? "image" : String(a))).join(",")})`);
    };
  const ctx = { save: record("save"), restore: record("restore"), translate: record("translate"), scale: record("scale"), drawImage: record("drawImage") };
  return { ctx: ctx as unknown as DrawingContext, calls };
}

describe("a placed character", () => {
  it("can be selected, moved and resized like a shape or sticker", () => {
    const placed = addItem(emptyDrawing, "layer-1", hero());
    const item = placed.layers[0]!.items[0]!;
    expect(isPlaced(item)).toBe(true);
    const moved = updatePlaced(placed, "c1", { x: 4, size: 3 });
    expect(moved.layers[0]!.items[0]).toMatchObject({ x: 4, y: 3, size: 3, aspect: 1.5 });
  });

  it("is as tall as its picture: hits and outlines follow its own height", () => {
    expect(halfExtents(hero())).toEqual({ x: 1, y: 1.5 });
    const layer = { id: "l", name: "L", visible: true, items: [hero()] };
    expect(topPlacedAt(layer, { x: 3, y: 4.4 })?.id).toBe("c1");
    expect(topPlacedAt(layer, { x: 4.2, y: 3 })).toBeUndefined();
  });

  it("flips left to right and back, leaving everything else alone", () => {
    const d = addItem(addItem(emptyDrawing, "layer-1", hero()), "layer-1", { kind: "shape", id: "s1", shape: "star", color: "#000", x: 1, y: 1, size: 1 });
    const once = flipCharacter(d, "c1");
    expect(once.layers[0]!.items[0]).toMatchObject({ flipped: true });
    expect(once.layers[0]!.items[1]).toBe(d.layers[0]!.items[1]);
    expect(flipCharacter(once, "c1").layers[0]!.items[0]).toMatchObject({ flipped: false });
    // The original drawing is untouched (undo keeps it).
    expect(d.layers[0]!.items[0]).toMatchObject({ flipped: false });
    // Flipping a shape does nothing.
    expect(flipCharacter(d, "s1")).toEqual(d);
  });

  it("draws its own pixels at its size, centered, mirrored when flipped", () => {
    const plain = recorder();
    renderItem(plain.ctx, hero(), 100);
    expect(plain.calls).toEqual(["save()", "translate(3,3)", "drawImage(image,-1,-1.5,2,3)", "restore()"]);
    const flipped = recorder();
    renderItem(flipped.ctx, hero({ flipped: true }), 100);
    expect(flipped.calls).toEqual(["save()", "translate(3,3)", "scale(-1,1)", "drawImage(image,-1,-1.5,2,3)", "restore()"]);
  });
});

describe("cutting a part out", () => {
  const picture = { x: 0.125, y: 0.125, width: 8, height: 5 };

  it("takes the box between the two corners, kept inside the picture", () => {
    expect(cutoutBox({ x: 3, y: 4 }, { x: 1, y: 2 }, picture)).toEqual({ x: 1, y: 2, width: 2, height: 2 });
    expect(cutoutBox({ x: -1, y: 1 }, { x: 2, y: 9 }, picture)).toEqual({ x: 0.125, y: 1, width: 1.875, height: 4.125 });
  });

  it("ignores a tap or a sliver", () => {
    expect(cutoutBox({ x: 2, y: 2 }, { x: 2.1, y: 4 }, picture)).toBeNull();
    expect(cutoutBox({ x: 2, y: 2 }, { x: 2, y: 2 }, picture)).toBeNull();
  });

  it("saves at 150 pixels per inch, lower for big parts so the longest side fits", () => {
    expect(characterPxPerIn({ x: 0, y: 0, width: 2, height: 3 })).toBe(CHARACTER_PX_PER_IN);
    const big = { x: 0, y: 0, width: 8.5, height: 4 };
    expect(characterPxPerIn(big) * big.width).toBeCloseTo(MAX_CHARACTER_PX);
  });

  it("trims the empty edges to the drawn pixels, and finds nothing in an empty part", () => {
    const width = 5;
    const height = 4;
    const rgba = new Uint8ClampedArray(width * height * 4);
    const paint = (x: number, y: number, alpha = 255) => (rgba[(y * width + x) * 4 + 3] = alpha);
    expect(opaqueBounds(rgba, width, height)).toBeNull();
    // A faint smudge doesn't count.
    paint(0, 0, 5);
    expect(opaqueBounds(rgba, width, height)).toBeNull();
    paint(1, 1);
    paint(3, 2);
    expect(opaqueBounds(rgba, width, height)).toEqual({ x: 1, y: 1, width: 3, height: 2 });
  });
});
