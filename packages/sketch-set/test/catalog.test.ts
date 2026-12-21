import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  GENERATOR_VERSION,
  type Manifest,
  SET_SEED,
  buildCatalog,
  drawingEdgeCases,
  edgeCasesOf,
  media,
  photoEdgeCases,
  productAgeBandForAge,
  productAgeBands,
  styleBands,
  subjects,
} from "../src/index.js";

const catalog = buildCatalog();
const manifest = JSON.parse(readFileSync(path.join(import.meta.dirname, "..", "manifest.json"), "utf8")) as Manifest;

describe("the catalog", () => {
  it("has at least 50 pictures with unique ids and seeds", () => {
    expect(catalog.length).toBeGreaterThanOrEqual(50);
    expect(new Set(catalog.map((i) => i.id)).size).toBe(catalog.length);
    expect(new Set(catalog.map((i) => i.seed)).size).toBe(catalog.length);
  });

  it("covers both media, every age from 5 to 12, every style band and product age band, and every subject in each medium", () => {
    for (const m of media) {
      const items = catalog.filter((i) => i.medium === m);
      expect(items.length).toBeGreaterThanOrEqual(25);
      for (const b of styleBands) expect(items.filter((i) => i.styleBand === b).length, `${m} ${b}`).toBeGreaterThanOrEqual(8);
      for (const b of productAgeBands) expect(items.some((i) => productAgeBandForAge(i.age) === b), `${m} ${b}`).toBe(true);
      for (let age = 5; age <= 12; age++) expect(items.some((i) => i.age === age), `${m} age ${age}`).toBe(true);
      for (const s of subjects) expect(items.some((i) => i.subject === s), `${m} ${s}`).toBe(true);
    }
  });

  it("has every drawing edge case in both media, and every photo edge case on paper only", () => {
    for (const m of media) {
      for (const e of drawingEdgeCases) {
        expect(catalog.filter((i) => i.medium === m && i.drawingEdgeCases.includes(e)).length, `${m} ${e}`).toBeGreaterThanOrEqual(2);
      }
    }
    for (const e of photoEdgeCases) {
      expect(catalog.filter((i) => i.medium === "paper" && i.photoEdgeCases.includes(e)).length, e).toBeGreaterThanOrEqual(3);
    }
    expect(catalog.filter((i) => i.medium === "screen" && i.photoEdgeCases.length > 0)).toEqual([]);
  });

  it("keeps clean pictures (no edge case) in every band and medium as the baseline", () => {
    for (const m of media) for (const b of styleBands) expect(catalog.some((i) => i.medium === m && i.styleBand === b && edgeCasesOf(i).length === 0)).toBe(true);
  });

  it("is a different set for a different seed", () => {
    const other = buildCatalog(SET_SEED + 1);
    expect(other.map((i) => i.id)).toEqual(catalog.map((i) => i.id));
    expect(other.every((i, n) => i.seed !== catalog[n]?.seed)).toBe(true);
  });
});

describe("the committed manifest", () => {
  it("matches the catalog and the generator version", () => {
    expect(manifest.generatorVersion).toBe(GENERATOR_VERSION);
    expect(manifest.setSeed).toBe(SET_SEED);
    expect(manifest.count).toBe(catalog.length);
    expect(manifest.items.map((e) => ({ id: e.id, medium: e.medium, age: e.age, styleBand: e.styleBand, subject: e.subject, edgeCases: e.edgeCases, seed: e.seed }))).toEqual(
      catalog.map((i) => ({ id: i.id, medium: i.medium, age: i.age, styleBand: i.styleBand, subject: i.subject, edgeCases: edgeCasesOf(i), seed: i.seed })),
    );
  });

  it("states the provenance and names files by format", () => {
    expect(manifest.provenance).toMatch(/No real child/);
    expect(manifest.provenance).toMatch(/no AI model output/);
    for (const e of manifest.items) {
      expect(e.file).toBe(`${e.id}.${e.format === "png" ? "png" : "jpg"}`);
      expect(e.format).toBe(e.medium === "screen" ? "png" : "jpeg");
      expect(e.capture === null).toBe(e.medium === "screen");
      expect(e.productAgeBand).toBe(productAgeBandForAge(e.age));
      expect(e.pixelSha256).toMatch(/^[0-9a-f]{64}$/);
    }
  });
});
