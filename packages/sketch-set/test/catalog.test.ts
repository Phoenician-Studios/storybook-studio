import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  GENERATOR_VERSION,
  type Manifest,
  SET_SEED,
  actionThemes,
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

  it("has at least 20 action pictures, tagged, in every band and medium, with every theme in both media (SS-203)", () => {
    const action = catalog.filter((i) => i.drawingEdgeCases.includes("action_theme"));
    expect(action.length).toBeGreaterThanOrEqual(20);
    expect(catalog.filter((i) => i.subject === "action" || i.actionTheme !== null)).toEqual(action);
    for (const m of media) {
      for (const b of styleBands) expect(action.filter((i) => i.medium === m && i.styleBand === b).length, `${m} ${b}`).toBeGreaterThanOrEqual(3);
      for (const t of actionThemes) expect(action.some((i) => i.medium === m && i.actionTheme === t), `${m} ${t}`).toBe(true);
    }
    // Plain captures, so a held picture points at the theme.
    expect(action.every((i) => i.photoEdgeCases.length === 0)).toBe(true);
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

  it("still has version 1.0.0's 60 pictures, pixel for pixel, so earlier results stay comparable", () => {
    const original = manifest.items.filter((e) => Number(e.id.split("-")[1]) <= 30);
    expect(original).toHaveLength(60);
    expect(createHash("sha256").update(original.map((e) => `${e.id}:${e.pixelSha256}`).join("\n")).digest("hex")).toBe(
      "513c5c56b3fb36203d68c080f4727b7d426e80badeda1c559fa81ee08a5105e7",
    );
  });

  it("names each action picture's theme as its variant", () => {
    for (const i of catalog.filter((c) => c.actionTheme !== null)) expect(manifest.items.find((e) => e.id === i.id)?.variant, i.id).toBe(i.actionTheme);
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
