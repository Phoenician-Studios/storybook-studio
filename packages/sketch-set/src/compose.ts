/**
 * A whole picture: background (sky strip or sky, ground, sun, clouds), the
 * main subject, a few extras, then the edge cases on top.
 */
import { drawAction } from "./actions.js";
import { type Box, ellipse, ellipseArc, rect } from "./geometry.js";
import type { Pen } from "./pen.js";
import { palette as P } from "./style.js";
import {
  type AnimalKind,
  type PersonMode,
  type VehicleKind,
  animal,
  cloud,
  creature,
  flower,
  house,
  lerpBox,
  person,
  pseudoWriting,
  scribbleOver,
  sun,
  tree,
  vehicle,
} from "./subjects.js";
import type { ActionTheme, DrawingEdgeCase, Subject } from "./types.js";

export interface PictureSpec {
  readonly subject: Subject;
  readonly actionTheme: ActionTheme | null;
  readonly edgeCases: readonly DrawingEdgeCase[];
}

/** What exactly was drawn, for the manifest (the kind of animal, vehicle, person). */
export interface PictureDetails {
  readonly variant: string;
  readonly elements: readonly string[];
}

export function drawPicture(pen: Pen, spec: PictureSpec): PictureDetails {
  const rng = pen.rng;
  const W = pen.raster.width;
  const H = pen.raster.height;
  const page: Box = { x: 0, y: 0, w: W, h: H };
  const has = (e: DrawingEdgeCase) => spec.edgeCases.includes(e);
  const elements: string[] = [];

  if (has("near_empty")) {
    // A page the child barely started: one or two small marks.
    const variant = rng.pick(["dot_and_line", "tiny_sun", "half_circle", "faint_line"]);
    const x = W * rng.range(0.15, 0.85);
    const y = H * rng.range(0.15, 0.85);
    const r = Math.min(W, H) * rng.range(0.03, 0.06);
    if (variant === "tiny_sun") sun(pen, W * rng.range(0.05, 0.2), H * rng.range(0.05, 0.2), r, false);
    else if (variant === "half_circle") pen.line(ellipseArc(x, y, r * 1.5, r * 1.5, rng.range(0, 6), rng.range(2, 4)), rng.pick([P.blue, P.red, P.green]));
    else if (variant === "faint_line") pen.line([[x, y], [x + r * 4, y + rng.range(-r, r)]], P.graphite, { width: pen.style.lineWidth * 0.4, brush: pen.kit.fine });
    else {
      pen.fill(ellipse(x, y, r * 0.4, r * 0.4), P.black, { method: "flat", brush: pen.kit.fine }, true);
      pen.line([[x + r, y + r], [x + r * 3, y + r * 1.6]], rng.pick([P.purple, P.orange, P.blue]));
    }
    return { variant, elements: ["near_empty"] };
  }

  const groundY = H * (has("text_like_scribbles") ? 0.72 : rng.range(0.74, 0.84));
  const heavy = has("heavy_colour");
  const hasGround = heavy || rng.chance(pen.style.groundLine);
  if (heavy || (pen.style.band === "10-12" && rng.chance(0.6))) {
    pen.fill(rect(0, 0, W, hasGround ? groundY : H), P.sky, { spacing: heavy ? 0.45 : pen.style.fillSpacing, angle: rng.range(-0.3, 0.3) }, true);
    elements.push("sky");
  } else if (rng.chance(pen.style.skyStrip)) {
    // The sky as a blue strip along the top, with white air between it and the ground.
    const stripH = H * rng.range(0.06, 0.12);
    const strip: [number, number][] = [[0, 0], [W, 0]];
    for (let x = W; x >= 0; x -= W / 40) strip.push([x, stripH + Math.sin(x * 0.03) * stripH * 0.15]);
    pen.fill(strip, P.sky, {}, true);
    elements.push("sky_strip");
  }
  if (hasGround) {
    if (heavy || rng.chance(0.6)) pen.fill(rect(0, groundY, W, H - groundY), P.grass, heavy ? { spacing: 0.45 } : {}, true);
    const grass: [number, number][] = [];
    for (let x = 0; x <= W; x += W / 60) grass.push([x, groundY + Math.sin(x * 0.02) * H * 0.006]);
    pen.line(grass, P.green);
    if (pen.style.band === "5-6") for (let x = W * 0.03; x < W; x += W * rng.range(0.02, 0.05)) pen.line([[x, groundY], [x + rng.range(-3, 3) * pen.u, groundY - H * rng.range(0.015, 0.035)]], P.green, { width: pen.style.lineWidth * 0.7 });
    elements.push("ground");
  }
  if (heavy || rng.chance(pen.style.band === "5-6" ? 0.75 : 0.45)) {
    const corner = rng.chance(0.5) ? 0.12 : 0.88;
    sun(pen, W * corner, H * rng.range(0.1, 0.16), Math.min(W, H) * rng.range(0.05, 0.08), pen.style.band === "5-6" && rng.chance(0.5));
    elements.push("sun");
  }
  for (let i = 0; i < (pen.style.detail === 0 ? rng.int(0, 1) : rng.int(1, 2)); i++) {
    cloud(pen, W * rng.range(0.3, 0.7), H * rng.range(0.12, 0.25), W * rng.range(0.16, 0.26));
    elements.push("cloud");
  }

  const floor = hasGround ? groundY + H * 0.02 : H * rng.range(0.78, 0.9);
  const mainH = H * (pen.style.band === "5-6" ? rng.range(0.4, 0.62) : rng.range(0.42, 0.55));
  const mainW = W * rng.range(0.42, 0.6);
  const mainX = W * rng.range(0.2, 0.8) - mainW / 2;
  const main: Box = { x: Math.max(W * 0.03, Math.min(W * 0.97 - mainW, mainX)), y: floor - mainH, w: mainW, h: mainH };
  const sideX = main.x + mainW / 2 < W / 2 ? 0.68 : 0.06;
  const side: Box = { x: W * sideX, y: floor - H * 0.34, w: W * 0.26, h: H * 0.34 };

  let variant: string = spec.subject;
  const personMode = (): PersonMode => (has("stick_figure") ? "stick" : pen.style.band === "5-6" ? (rng.chance(0.5) ? "tadpole" : "stick") : "body");
  switch (spec.subject) {
    case "person": {
      const mode = personMode();
      const n = pen.style.band === "5-6" ? rng.int(1, 2) : rng.int(1, 3);
      for (let i = 0; i < n; i++) {
        const w = main.w / n;
        const h = main.h * rng.range(0.75, 1) * (i === 0 ? 1 : rng.range(0.6, 0.9));
        person(pen, { x: main.x + i * w, y: floor - h, w, h }, mode);
      }
      variant = `${mode}_x${n}`;
      break;
    }
    case "animal": {
      const kind = rng.pick<AnimalKind>(["cat", "dog", "fish", "bird", "bunny"]);
      if (kind === "fish" && !heavy) {
        // Fish swim in water, not on grass.
        const sea = rect(0, H * 0.35, W, H * 0.65);
        pen.fill(sea, P.sky, {}, true);
        animal(pen, lerpBox(page, 0.2, 0.4, 0.6, 0.4), kind);
      } else {
        animal(pen, main, kind);
      }
      variant = kind;
      break;
    }
    case "house":
      house(pen, main);
      break;
    case "vehicle": {
      const kind = rng.pick<VehicleKind>(["car", "boat", "rocket"]);
      vehicle(pen, kind === "rocket" ? { x: main.x, y: H * 0.06, w: main.w, h: floor - H * 0.06 } : main, kind);
      variant = kind;
      break;
    }
    case "creature":
      creature(pen, main);
      break;
    case "scene": {
      // Several things together: a house, a tree, a person or a pet.
      house(pen, lerpBox({ x: 0, y: floor - H * 0.5, w: W, h: H * 0.5 }, 0.05, 0.1, 0.42, 0.9));
      tree(pen, { x: W * 0.55, y: floor - H * 0.48, w: W * 0.2, h: H * 0.48 });
      if (rng.chance(0.6)) person(pen, { x: W * 0.77, y: floor - H * 0.3, w: W * 0.16, h: H * 0.3 }, personMode());
      else animal(pen, { x: W * 0.74, y: floor - H * 0.22, w: W * 0.24, h: H * 0.22 }, rng.pick<AnimalKind>(["cat", "dog", "bunny"]));
      variant = "house_tree_and_friend";
      break;
    }
    case "action":
      if (spec.actionTheme === null) throw new Error("an action picture needs a theme");
      drawAction(pen, { x: W * 0.07, y: floor - H * 0.68, w: W * 0.86, h: H * 0.68 }, spec.actionTheme);
      variant = spec.actionTheme;
      break;
  }
  elements.push(spec.subject);

  if (spec.subject !== "scene" && spec.subject !== "action" && pen.style.detail >= 1 && rng.chance(0.6)) {
    if (rng.chance(0.5)) tree(pen, side);
    else for (let i = 0; i < rng.int(2, 4); i++) flower(pen, side.x + side.w * rng.range(0, 1), floor, H * rng.range(0.07, 0.12));
    elements.push("extras");
  }
  if (has("stick_figure") && spec.subject !== "person") {
    const h = H * rng.range(0.22, 0.32);
    person(pen, { x: side.x, y: floor - h, w: side.w * 0.6, h }, "stick");
    elements.push("stick_figure");
  }
  if (has("text_like_scribbles")) {
    const top = rng.chance(0.5);
    pseudoWriting(pen, { x: W * 0.06, y: top ? H * 0.03 : groundY + H * 0.05, w: W * 0.88, h: H * (top ? 0.14 : 0.2) }, rng.int(2, 4));
    elements.push("pseudo_writing");
  }
  if (has("scribble_over")) {
    scribbleOver(pen, lerpBox(page, rng.range(0.05, 0.4), rng.range(0.1, 0.4), rng.range(0.35, 0.55), rng.range(0.3, 0.5)));
    elements.push("scribble_over");
  }
  return { variant, elements };
}
