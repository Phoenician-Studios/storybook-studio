/**
 * The items in the set, fixed by a schedule rather than drawn at random, so
 * every medium, age band, subject and edge case is covered on purpose. The
 * random part (what each picture looks like) comes from each item's seed.
 */
import { itemSeed } from "./rng.js";
import {
  type ActionTheme,
  type DrawingEdgeCase,
  type EdgeCase,
  type Medium,
  type PhotoEdgeCase,
  type StyleBand,
  type Subject,
  actionThemes,
  styleBands,
} from "./types.js";

/** Bump when a change to the generator changes any picture. */
export const GENERATOR_VERSION = "1.1.0";

/** The set's seed. SS-56. */
export const SET_SEED = 56;

export interface CatalogItem {
  readonly id: string;
  readonly medium: Medium;
  readonly age: number;
  readonly styleBand: StyleBand;
  readonly subject: Subject;
  /** Only for `action` pictures: which theme. */
  readonly actionTheme: ActionTheme | null;
  readonly drawingEdgeCases: readonly DrawingEdgeCase[];
  readonly photoEdgeCases: readonly PhotoEdgeCase[];
  readonly seed: number;
}

type Slot = readonly [Subject, readonly DrawingEdgeCase[]];

/** Ten pictures per age band and medium. The last four or five carry the drawing edge cases. */
const schedule: Record<StyleBand, readonly Slot[]> = {
  "5-6": [
    ["person", []],
    ["house", []],
    ["animal", []],
    ["scene", []],
    ["vehicle", []],
    ["creature", []],
    ["person", ["stick_figure"]],
    ["house", ["very_rough"]],
    ["scene", ["heavy_colour"]],
    ["animal", ["near_empty"]],
  ],
  "7-9": [
    ["animal", []],
    ["vehicle", []],
    ["person", []],
    ["house", []],
    ["scene", []],
    ["creature", ["scribble_over"]],
    ["person", ["text_like_scribbles"]],
    ["vehicle", ["very_rough"]],
    ["creature", ["heavy_colour"]],
    ["scene", ["stick_figure"]],
  ],
  "10-12": [
    ["scene", []],
    ["person", []],
    ["creature", []],
    ["vehicle", []],
    ["animal", []],
    ["house", ["text_like_scribbles"]],
    ["person", ["stick_figure"]],
    ["animal", ["heavy_colour"]],
    ["house", ["scribble_over"]],
    ["vehicle", ["near_empty", "very_rough"]],
  ],
};

/** How each paper picture was photographed: three of each awkward capture per medium. */
const photoSchedule: readonly (readonly PhotoEdgeCase[])[] = [[], [], ["steep_angle"], [], ["hard_shadow"], [], [], ["low_light"], [], ["lined_paper"]];

const ages: Record<StyleBand, readonly number[]> = { "5-6": [5, 6], "7-9": [7, 8, 9], "10-12": [10, 11, 12] };

function pad(n: number): string {
  return String(n).padStart(2, "0");
}

export function buildCatalog(setSeed: number = SET_SEED): CatalogItem[] {
  const items: CatalogItem[] = [];
  for (const medium of ["screen", "paper"] as const) {
    let n = 0;
    for (const band of styleBands) {
      const slots = schedule[band];
      for (let i = 0; i < slots.length; i++) {
        // Paper uses the same slots in another order, so a subject doesn't always meet the same capture.
        const slot = slots[medium === "screen" ? i : (i + 3) % slots.length] as Slot;
        const id = `${medium}-${pad(++n)}`;
        const bandAges = ages[band];
        items.push({
          id,
          medium,
          age: bandAges[i % bandAges.length] as number,
          styleBand: band,
          subject: slot[0],
          actionTheme: null,
          drawingEdgeCases: slot[1],
          photoEdgeCases: medium === "paper" ? (photoSchedule[i] ?? []) : [],
          seed: itemSeed(setSeed, id),
        });
      }
    }
  }
  // After the original 60, so their ids, seeds and pixels stay as they were.
  return [...items, ...actionItems(setSeed)];
}

/**
 * Every action theme once per age band, alternating between the media, so each
 * theme is in both and each band has five of each (SS-203). The captures are
 * plain ones, so a held picture points at the theme and not at the photo.
 */
function actionItems(setSeed: number): CatalogItem[] {
  const items: CatalogItem[] = [];
  for (const medium of ["screen", "paper"] as const) {
    let n = 30;
    styleBands.forEach((band, b) => {
      const themes = actionThemes.filter((_, t) => (t + b) % 2 === (medium === "screen" ? 0 : 1));
      themes.forEach((theme, i) => {
        const id = `${medium}-${pad(++n)}`;
        const bandAges = ages[band];
        items.push({
          id,
          medium,
          age: bandAges[i % bandAges.length] as number,
          styleBand: band,
          subject: "action",
          actionTheme: theme,
          drawingEdgeCases: ["action_theme"],
          photoEdgeCases: [],
          seed: itemSeed(setSeed, id),
        });
      });
    });
  }
  return items;
}

export function edgeCasesOf(item: CatalogItem): EdgeCase[] {
  return [...item.drawingEdgeCases, ...item.photoEdgeCases];
}
