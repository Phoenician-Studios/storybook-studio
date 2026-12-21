/**
 * Seeded randomness. Every random choice in the set comes from here, so one
 * seed gives the same pictures on any machine. Integer arithmetic only
 * (Math.imul and 32-bit shifts), so the stream itself doesn't depend on the
 * platform's floating point.
 */

/** FNV-1a over a string, for turning an item id and the set seed into a seed. */
export function hashString(text: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h >>> 0;
}

/** The seed for one item: the set seed and the item id, hashed together. */
export function itemSeed(setSeed: number, itemId: string): number {
  return hashString(`${setSeed >>> 0}:${itemId}`);
}

export class Rng {
  private state: number;

  constructor(seed: number) {
    // Never start mulberry32 at zero; it still works, but this keeps
    // neighbouring seeds apart.
    this.state = (seed ^ 0x9e3779b9) >>> 0;
  }

  /** mulberry32: a float in [0, 1). */
  next(): number {
    this.state = (this.state + 0x6d2b79f5) >>> 0;
    let t = this.state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }

  /** A float in [min, max). */
  range(min: number, max: number): number {
    return min + (max - min) * this.next();
  }

  /** An integer in [min, max], both included. */
  int(min: number, max: number): number {
    return min + Math.floor(this.next() * (max - min + 1));
  }

  chance(p: number): boolean {
    return this.next() < p;
  }

  pick<T>(items: readonly T[]): T {
    if (items.length === 0) throw new Error("pick from an empty list");
    return items[Math.floor(this.next() * items.length)] as T;
  }

  /** Roughly normal (sum of three uniforms), mean 0, standard deviation about 1. */
  gauss(): number {
    return (this.next() + this.next() + this.next() - 1.5) * 2;
  }

  /** A new generator whose stream is independent of this one's next values. */
  fork(label: string): Rng {
    return new Rng(hashString(`${this.state}:${label}`));
  }
}
