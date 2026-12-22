/**
 * The things children draw, built from wobbly primitives. Each drawer gets a
 * box in pixels and draws inside it (roughly: children don't stay inside
 * boxes). Faces are dots and a curve, never anything realistic.
 */
import { type Box, type Path, type Point, blob, ellipse, ellipseArc, lerp, rect, resample, rotate } from "./geometry.js";
import type { Pen } from "./pen.js";
import type { Rgb } from "./raster.js";
import { type ColourName, funColours, palette } from "./style.js";

const P = palette;

function colour(name: ColourName): Rgb {
  return P[name];
}

export function anyColour(pen: Pen, not: readonly ColourName[] = []): Rgb {
  return colour(pen.rng.pick(funColours.filter((c) => !not.includes(c))));
}

/** Outline colour: dark for pens, graphite for pencil, sometimes the fill colour itself for the youngest. */
export function inkFor(pen: Pen, fillColour?: Rgb): Rgb {
  if (pen.kit.outline.name === "pencil") return P.graphite;
  if (fillColour && pen.style.band === "5-6" && pen.rng.chance(0.4)) return fillColour;
  return P.black;
}

/** Jitter a proportion the way children get sizes "wrong". */
export function vary(pen: Pen, v: number): number {
  return v * (1 + pen.rng.range(-1, 1) * pen.style.proportion);
}

export function dot(pen: Pen, x: number, y: number, r: number, c: Rgb): void {
  pen.fill(ellipse(x, y, r, r * pen.rng.range(0.8, 1.2), 2), c, { method: "flat", brush: pen.kit.fine }, true);
}

export function shape(pen: Pen, poly: Path, fillColour: Rgb | null, ink?: Rgb): void {
  if (fillColour) pen.fill(poly, fillColour);
  pen.outline(poly, ink ?? inkFor(pen, fillColour ?? undefined));
}

export function shadeSide(pen: Pen): "left" | "right" {
  return pen.rng.chance(0.5) ? "left" : "right";
}

export function face(pen: Pen, cx: number, cy: number, r: number): void {
  const eyeDx = r * vary(pen, 0.38);
  const eyeY = cy - r * 0.15;
  const eyeR = Math.max(2, r * 0.09);
  dot(pen, cx - eyeDx, eyeY, eyeR, P.black);
  dot(pen, cx + eyeDx, eyeY, eyeR, P.black);
  const smile = ellipseArc(cx, cy + r * 0.1, r * 0.45, r * vary(pen, 0.35), 0.35, Math.PI - 0.7);
  pen.line(smile, pen.style.band === "5-6" && pen.rng.chance(0.5) ? P.red : P.black, { brush: pen.kit.fine, width: pen.style.lineWidth * 0.7 });
  if (pen.style.detail >= 2) {
    pen.line([[cx - eyeDx - eyeR * 2, eyeY - eyeR * 3], [cx - eyeDx + eyeR * 2, eyeY - eyeR * 3.4]], P.black, { brush: pen.kit.fine, width: 3 });
    pen.line([[cx + eyeDx - eyeR * 2, eyeY - eyeR * 3.4], [cx + eyeDx + eyeR * 2, eyeY - eyeR * 3]], P.black, { brush: pen.kit.fine, width: 3 });
  }
}

export type PersonMode = "stick" | "tadpole" | "body";

export function person(pen: Pen, box: Box, mode: PersonMode): void {
  const rng = pen.rng;
  const cx = box.x + box.w / 2;
  const ink = inkFor(pen);
  if (mode === "tadpole") {
    // The classic age-5 person: a big head with arms and legs straight out of it.
    const r = Math.min(box.w, box.h) * vary(pen, 0.28);
    const cy = box.y + r * 1.1;
    shape(pen, ellipse(cx, cy, r, r * vary(pen, 1)), rng.chance(0.4) ? P.tan : null, ink);
    face(pen, cx, cy, r);
    const legTop = cy + r * 0.9;
    pen.line([[cx - r * 0.35, legTop], [cx - r * vary(pen, 0.6), box.y + box.h]], ink);
    pen.line([[cx + r * 0.35, legTop], [cx + r * vary(pen, 0.6), box.y + box.h]], ink);
    pen.line([[cx - r, cy], [cx - r * vary(pen, 2), cy - r * rng.range(-0.6, 0.8)]], ink);
    pen.line([[cx + r, cy], [cx + r * vary(pen, 2), cy - r * rng.range(-0.6, 0.8)]], ink);
    for (let i = 0; i < rng.int(0, 5); i++) {
      const a = -Math.PI / 2 + rng.range(-0.8, 0.8);
      pen.line([[cx + Math.cos(a) * r, cy + Math.sin(a) * r], [cx + Math.cos(a) * r * 1.35, cy + Math.sin(a) * r * 1.35]], P.brown);
    }
    return;
  }
  const h = box.h;
  const headR = h * vary(pen, mode === "stick" ? 0.12 : 0.11);
  const headY = box.y + headR;
  const neckY = headY + headR;
  const hipY = box.y + h * vary(pen, 0.58);
  const footY = box.y + h;
  if (mode === "stick") {
    shape(pen, ellipse(cx, headY, headR, headR * vary(pen, 1.05)), null, ink);
    face(pen, cx, headY, headR);
    pen.line([[cx, neckY], [cx + rng.range(-1, 1) * headR * 0.2, hipY]], ink);
    const shoulderY = neckY + (hipY - neckY) * 0.25;
    const up = rng.chance(0.5) ? -1 : 1;
    pen.line([[cx, shoulderY], [cx - h * vary(pen, 0.25), shoulderY + up * h * rng.range(0.05, 0.18)]], ink);
    pen.line([[cx, shoulderY], [cx + h * vary(pen, 0.25), shoulderY + up * h * rng.range(0.05, 0.18)]], ink);
    pen.line([[cx, hipY], [cx - h * vary(pen, 0.16), footY]], ink);
    pen.line([[cx, hipY], [cx + h * vary(pen, 0.16), footY]], ink);
    return;
  }
  // A body with clothes: a shirt or a dress, arms, legs and shoes.
  const shirt = anyColour(pen);
  const dress = rng.chance(0.5);
  const shoulderW = headR * vary(pen, 1.2);
  const torso: Path = dress
    ? [[cx - shoulderW * 0.8, neckY], [cx + shoulderW * 0.8, neckY], [cx + shoulderW * 1.8, hipY + h * 0.08], [cx - shoulderW * 1.8, hipY + h * 0.08]]
    : rect(cx - shoulderW, neckY, shoulderW * 2, hipY - neckY);
  const legTop = dress ? hipY + h * 0.08 : hipY;
  const legW = pen.style.detail >= 2 ? pen.style.lineWidth * 2.2 : pen.style.lineWidth * 1.4;
  const trousers = dress ? P.tan : anyColour(pen, ["yellow"]);
  pen.line([[cx - shoulderW * 0.45, legTop], [cx - shoulderW * vary(pen, 0.6), footY - h * 0.03]], dress ? ink : trousers, { width: legW });
  pen.line([[cx + shoulderW * 0.45, legTop], [cx + shoulderW * vary(pen, 0.6), footY - h * 0.03]], dress ? ink : trousers, { width: legW });
  for (const side of [-1, 1]) {
    const fx = cx + side * shoulderW * 0.75;
    shape(pen, ellipse(fx, footY - h * 0.025, headR * 0.45, headR * 0.22), P.black, ink);
    const handY = neckY + (hipY - neckY) * rng.range(0.4, 0.9);
    const hx = cx + side * (shoulderW + h * vary(pen, 0.18));
    pen.line([[cx + side * shoulderW, neckY + headR * 0.3], [hx, handY]], shirt, { width: legW * 0.9 });
    if (pen.style.detail >= 1) shape(pen, ellipse(hx, handY, headR * 0.22, headR * 0.22), P.tan, ink);
  }
  if (pen.style.detail >= 2) pen.line([[cx, neckY - headR * 0.1], [cx, neckY + headR * 0.2]], ink, { width: legW });
  pen.fill(torso, shirt, {}, true);
  if (pen.style.shading) pen.hatch(torso, P.black, shadeSide(pen));
  pen.outline(torso, ink);
  const head = ellipse(cx, headY, headR, headR * vary(pen, 1.08));
  pen.fill(head, P.tan);
  pen.outline(head, ink);
  // Hair: a coloured cap or a few strands.
  const hair = pen.rng.pick<ColourName>(["brown", "black", "yellow", "orange"]);
  if (rng.chance(0.6)) {
    const cap = ellipseArc(cx, headY, headR * 1.05, headR * 1.05, Math.PI * 1.05, Math.PI * 0.9);
    pen.fill([...cap, [cx, headY - headR * 0.4]], colour(hair), {}, true);
  } else {
    for (let i = 0; i < 6; i++) {
      const a = Math.PI * (1.1 + i * 0.16);
      pen.line([[cx + Math.cos(a) * headR, headY + Math.sin(a) * headR], [cx + Math.cos(a) * headR * 1.3, headY + Math.sin(a) * headR * 1.3]], colour(hair));
    }
  }
  face(pen, cx, headY, headR);
}

export type AnimalKind = "cat" | "dog" | "fish" | "bird" | "bunny";

export function animal(pen: Pen, box: Box, kind: AnimalKind): void {
  const rng = pen.rng;
  const ink = inkFor(pen);
  const cx = box.x + box.w / 2;
  const cy = box.y + box.h / 2;
  if (kind === "fish") {
    const rx = box.w * vary(pen, 0.33);
    const ry = box.h * vary(pen, 0.22);
    const body = ellipse(cx, cy, rx, ry);
    const tail: Path = [[cx + rx * 0.9, cy], [cx + rx * 1.5, cy - ry * 0.9], [cx + rx * 1.5, cy + ry * 0.9]];
    const c = anyColour(pen);
    shape(pen, tail, c, ink);
    shape(pen, body, c, ink);
    dot(pen, cx - rx * 0.55, cy - ry * 0.2, Math.max(3, ry * 0.12), P.black);
    if (pen.style.detail >= 1) {
      for (let i = 0; i < 4; i++) pen.line(ellipseArc(cx - rx * 0.1 + i * rx * 0.25, cy, ry * 0.25, ry * 0.5, -1.2, 2.4), ink, { brush: pen.kit.fine, width: pen.style.lineWidth * 0.6 });
    }
    if (pen.style.shading) pen.hatch(body, P.black, "right");
    for (let i = 0; i < rng.int(1, 4); i++) {
      const r = box.h * rng.range(0.02, 0.05);
      pen.outline(ellipse(cx - rx - r * 2 - i * r * 2, cy - ry - i * r * 3, r, r), P.blue, { brush: pen.kit.fine, width: pen.style.lineWidth * 0.6 });
    }
    return;
  }
  if (kind === "bird") {
    const r = Math.min(box.w, box.h) * vary(pen, 0.28);
    const body = ellipse(cx, cy, r * 1.2, r);
    const c = anyColour(pen);
    pen.line([[cx - r * 0.3, cy + r * 0.9], [cx - r * 0.35, cy + r * 1.6]], P.orange);
    pen.line([[cx + r * 0.3, cy + r * 0.9], [cx + r * 0.35, cy + r * 1.6]], P.orange);
    shape(pen, body, c, ink);
    shape(pen, [[cx + r * 1.1, cy - r * 0.35], [cx + r * 1.7, cy - r * 0.15], [cx + r * 1.1, cy + r * 0.05]], P.orange, ink);
    dot(pen, cx + r * 0.6, cy - r * 0.35, Math.max(3, r * 0.1), P.black);
    pen.line(ellipseArc(cx - r * 0.1, cy, r * 0.6, r * 0.4, 0.1, Math.PI * 0.9), ink);
    if (pen.style.shading) pen.hatch(body, P.black, "left");
    return;
  }
  // Four legs: cat, dog, bunny.
  const bodyRx = box.w * vary(pen, 0.3);
  const bodyRy = box.h * vary(pen, 0.17);
  const bodyY = cy + box.h * 0.08;
  const bodyX = cx + box.w * 0.05;
  const body = ellipse(bodyX, bodyY, bodyRx, bodyRy);
  const headR = Math.min(box.w, box.h) * vary(pen, kind === "bunny" ? 0.15 : 0.17);
  const headX = bodyX - bodyRx * 0.85;
  const headY = bodyY - bodyRy * 1.2;
  const c: Rgb = kind === "cat" ? colour(rng.pick<ColourName>(["orange", "grey", "black", "yellow"])) : kind === "dog" ? P.brown : colour(rng.pick<ColourName>(["grey", "pink", "tan"]));
  for (let i = 0; i < 4; i++) {
    const lx = bodyX - bodyRx * 0.7 + (i * bodyRx * 1.4) / 3;
    pen.line([[lx, bodyY + bodyRy * 0.6], [lx + rng.range(-0.05, 0.05) * box.w, bodyY + bodyRy + box.h * vary(pen, 0.14)]], ink, { width: pen.style.lineWidth * 1.3 });
  }
  const tailBase: Point = [bodyX + bodyRx * 0.95, bodyY - bodyRy * 0.2];
  if (kind === "cat") pen.line(resample([tailBase, [tailBase[0] + bodyRx * 0.35, tailBase[1] - bodyRy * 1.2], [tailBase[0] + bodyRx * 0.2, tailBase[1] - bodyRy * 2]], 4), ink);
  else if (kind === "dog") pen.line([tailBase, [tailBase[0] + bodyRx * 0.3, tailBase[1] - bodyRy * 0.8]], ink);
  else shape(pen, ellipse(tailBase[0], tailBase[1], bodyRy * 0.3, bodyRy * 0.3), P.grey, ink);
  shape(pen, body, c, ink);
  if (pen.style.shading) pen.hatch(body, P.black, "right");
  if (kind === "dog" && pen.style.detail >= 1) for (let i = 0; i < 3; i++) dot(pen, bodyX + rng.range(-0.5, 0.5) * bodyRx, bodyY + rng.range(-0.3, 0.3) * bodyRy, bodyRy * 0.18, P.black);
  if (kind === "cat") {
    shape(pen, [[headX - headR * 0.9, headY - headR * 0.4], [headX - headR * 0.6, headY - headR * 1.5], [headX - headR * 0.1, headY - headR * 0.85]], c, ink);
    shape(pen, [[headX + headR * 0.9, headY - headR * 0.4], [headX + headR * 0.6, headY - headR * 1.5], [headX + headR * 0.1, headY - headR * 0.85]], c, ink);
  } else if (kind === "bunny") {
    shape(pen, ellipse(headX - headR * 0.4, headY - headR * 1.6, headR * 0.25, headR * 0.9), c, ink);
    shape(pen, ellipse(headX + headR * 0.4, headY - headR * 1.6, headR * 0.25, headR * 0.9), c, ink);
  }
  const head = ellipse(headX, headY, headR, headR * 0.95);
  shape(pen, head, c, ink);
  if (kind === "dog") {
    shape(pen, ellipse(headX - headR * 0.95, headY + headR * 0.1, headR * 0.3, headR * 0.6), P.black, ink);
    shape(pen, ellipse(headX + headR * 0.95, headY + headR * 0.1, headR * 0.3, headR * 0.6), P.black, ink);
  }
  face(pen, headX, headY, headR);
  if (kind === "cat") {
    for (const side of [-1, 1]) {
      for (let k = 0; k < 2; k++) {
        pen.line([[headX + side * headR * 0.3, headY + headR * 0.15], [headX + side * headR * 1.4, headY + headR * (0.05 + k * 0.25)]], ink, { brush: pen.kit.fine, width: pen.style.lineWidth * 0.5 });
      }
    }
  }
}

export function house(pen: Pen, box: Box): void {
  const rng = pen.rng;
  const ink = inkFor(pen);
  const wallW = box.w * vary(pen, 0.62);
  const wallH = box.h * vary(pen, 0.5);
  const x = box.x + (box.w - wallW) / 2;
  const groundY = box.y + box.h;
  const y = groundY - wallH;
  const roofH = box.h * vary(pen, 0.32);
  const wall = rect(x, y, wallW, wallH);
  const wallColour = colour(rng.pick<ColourName>(["yellow", "pink", "orange", "sky", "tan", "red"]));
  if (pen.style.detail >= 2) {
    // A side wall in rough perspective.
    const depth = wallW * 0.35;
    const side: Path = [[x + wallW, y], [x + wallW + depth, y - roofH * 0.35], [x + wallW + depth, groundY - roofH * 0.35], [x + wallW, groundY]];
    pen.fill(side, wallColour, {}, true);
    pen.hatch(side, P.black, "left");
    pen.outline(side, ink);
    const sideRoof: Path = [[x + wallW / 2, y - roofH], [x + wallW / 2 + depth, y - roofH * 1.35], [x + wallW + depth, y - roofH * 0.35], [x + wallW, y]];
    shape(pen, sideRoof, P.red, ink);
  }
  shape(pen, wall, wallColour, ink);
  const chimney = pen.style.detail >= 1 && rng.chance(0.6);
  if (chimney) {
    const chX = x + wallW * 0.68;
    shape(pen, rect(chX, y - roofH * 0.85, wallW * 0.11, roofH * 0.6), P.brown, ink);
    const spiral: Path = [];
    for (let t = 0; t < 14; t += 0.2) spiral.push([chX + wallW * 0.05 + Math.cos(t) * t * 2 * pen.u + t * 3 * pen.u, y - roofH * 0.9 - t * 7 * pen.u + Math.sin(t) * t * 2 * pen.u]);
    pen.line(spiral, P.grey, { brush: pen.kit.fine, width: pen.style.lineWidth * 0.7 });
  }
  const overhang = wallW * vary(pen, 0.08);
  const roof: Path = [[x - overhang, y], [x + wallW / 2 + rng.range(-0.08, 0.08) * wallW, y - roofH], [x + wallW + overhang, y]];
  shape(pen, roof, colour(rng.pick<ColourName>(["red", "brown", "orange", "purple"])), ink);
  const doorW = wallW * vary(pen, 0.22);
  const doorH = wallH * vary(pen, 0.5);
  const doorX = x + wallW * rng.range(0.2, 0.6);
  const door = rect(doorX, groundY - doorH, doorW, doorH);
  shape(pen, door, P.brown, ink);
  dot(pen, doorX + doorW * 0.78, groundY - doorH * 0.45, Math.max(2.5, doorW * 0.07), P.yellow);
  // Windows go on the side of the wall away from the door.
  const windows = pen.style.detail === 0 ? 1 : 2;
  const doorLeft = doorX + doorW / 2 < x + wallW / 2;
  const zoneX = doorLeft ? doorX + doorW + wallW * 0.06 : x + wallW * 0.06;
  const zoneW = doorLeft ? x + wallW - zoneX - wallW * 0.06 : doorX - zoneX - wallW * 0.06;
  const ww = Math.max(wallW * 0.1, Math.min((zoneW / windows) * 0.75, wallH * 0.35)) * vary(pen, 1);
  for (let i = 0; i < windows; i++) {
    const wx = zoneX + (zoneW / windows) * (i + 0.5) - ww / 2;
    const wy = y + wallH * rng.range(0.12, 0.22);
    shape(pen, rect(wx, wy, ww, ww), P.sky, ink);
    pen.line([[wx + ww / 2, wy], [wx + ww / 2, wy + ww]], ink, { brush: pen.kit.fine, width: pen.style.lineWidth * 0.6 });
    pen.line([[wx, wy + ww / 2], [wx + ww, wy + ww / 2]], ink, { brush: pen.kit.fine, width: pen.style.lineWidth * 0.6 });
  }
  if (pen.style.detail >= 2) {
    for (let fx = box.x; fx < box.x + box.w; fx += box.w * 0.07) {
      if (fx > x - overhang && fx < x + wallW * 1.4) continue;
      pen.line([[fx, groundY], [fx, groundY - box.h * 0.12]], P.brown, { width: pen.style.lineWidth * 0.8 });
    }
  }
}

export type VehicleKind = "car" | "boat" | "rocket";

export function vehicle(pen: Pen, box: Box, kind: VehicleKind): void {
  const rng = pen.rng;
  const ink = inkFor(pen);
  const c = anyColour(pen, ["yellow"]);
  if (kind === "rocket") {
    const w = box.w * vary(pen, 0.26);
    const cx = box.x + box.w / 2;
    const top = box.y + box.h * 0.18;
    const bottom = box.y + box.h * 0.78;
    const body = rect(cx - w / 2, top, w, bottom - top);
    const flame = blob(cx, bottom + box.h * 0.09, w * 0.35, box.h * 0.09, 5, 0.3, rng.range(0, 3));
    pen.fill(flame, P.orange, {}, true);
    pen.fill(ellipse(cx, bottom + box.h * 0.07, w * 0.18, box.h * 0.05), P.yellow, {}, true);
    shape(pen, [[cx - w / 2, bottom - box.h * 0.15], [cx - w * 1.1, bottom + box.h * 0.02], [cx - w / 2, bottom]], P.red, ink);
    shape(pen, [[cx + w / 2, bottom - box.h * 0.15], [cx + w * 1.1, bottom + box.h * 0.02], [cx + w / 2, bottom]], P.red, ink);
    pen.fill(body, P.grey, {}, true);
    if (pen.style.shading) pen.hatch(body, P.black, shadeSide(pen));
    pen.outline(body, ink);
    shape(pen, [[cx - w / 2, top], [cx, box.y + box.h * vary(pen, 0.02)], [cx + w / 2, top]], c, ink);
    shape(pen, ellipse(cx, top + (bottom - top) * 0.3, w * 0.25, w * 0.25), P.sky, ink);
    for (let i = 0; i < rng.int(2, 5); i++) star(pen, box.x + rng.range(0, 1) * box.w, box.y + rng.range(0, 1) * box.h, box.h * rng.range(0.025, 0.05));
    return;
  }
  if (kind === "boat") {
    const w = box.w * vary(pen, 0.7);
    const x = box.x + (box.w - w) / 2;
    const deckY = box.y + box.h * 0.62;
    const hull: Path = [[x, deckY], [x + w, deckY], [x + w * 0.82, deckY + box.h * 0.2], [x + w * 0.18, deckY + box.h * 0.2]];
    const mastX = x + w * vary(pen, 0.5);
    pen.line([[mastX, deckY], [mastX, box.y + box.h * 0.06]], P.brown, { width: pen.style.lineWidth * 1.2 });
    shape(pen, [[mastX + w * 0.03, box.y + box.h * 0.1], [mastX + w * 0.03, deckY - box.h * 0.06], [mastX + w * vary(pen, 0.38), deckY - box.h * 0.06]], P.yellow, ink);
    if (pen.style.detail >= 1) shape(pen, [[mastX, box.y + box.h * 0.06], [mastX - w * 0.13, box.y + box.h * 0.1], [mastX, box.y + box.h * 0.14]], P.red, ink);
    shape(pen, hull, c, ink);
    if (pen.style.shading) pen.hatch(hull, P.black, shadeSide(pen));
    for (let k = 0; k < 2; k++) {
      const wy = deckY + box.h * (0.25 + k * 0.08);
      const wave: Path = [];
      for (let t = 0; t <= 1; t += 0.01) wave.push([box.x + t * box.w, wy + Math.sin(t * Math.PI * 10 + k) * box.h * 0.02]);
      pen.line(wave, P.blue);
    }
    return;
  }
  const w = box.w * vary(pen, 0.82);
  const x = box.x + (box.w - w) / 2;
  const bodyTop = box.y + box.h * 0.45;
  const bodyBottom = box.y + box.h * 0.8;
  const body = rect(x, bodyTop, w, bodyBottom - bodyTop);
  const cabin: Path = [[x + w * 0.22, bodyTop], [x + w * 0.32, box.y + box.h * vary(pen, 0.2)], [x + w * 0.68, box.y + box.h * 0.2], [x + w * 0.8, bodyTop]];
  shape(pen, cabin, c, ink);
  if (pen.style.detail >= 1) {
    shape(pen, [[x + w * 0.3, bodyTop - box.h * 0.02], [x + w * 0.36, box.y + box.h * 0.26], [x + w * 0.48, box.y + box.h * 0.26], [x + w * 0.48, bodyTop - box.h * 0.02]], P.sky, ink);
    shape(pen, [[x + w * 0.52, bodyTop - box.h * 0.02], [x + w * 0.52, box.y + box.h * 0.26], [x + w * 0.64, box.y + box.h * 0.26], [x + w * 0.72, bodyTop - box.h * 0.02]], P.sky, ink);
  }
  pen.fill(body, c, {}, true);
  if (pen.style.shading) pen.hatch(body, P.black, shadeSide(pen));
  pen.outline(body, ink);
  if (pen.style.detail >= 1) {
    shape(pen, ellipse(x + w * 0.96, bodyTop + (bodyBottom - bodyTop) * 0.3, w * 0.03, w * 0.03), P.yellow, ink);
    pen.line([[x + w * 0.5, bodyTop], [x + w * 0.5, bodyBottom]], ink, { brush: pen.kit.fine, width: pen.style.lineWidth * 0.6 });
  }
  const wheelR = box.h * vary(pen, 0.12);
  for (const fx of [0.24, 0.76]) {
    const wx = x + w * fx;
    shape(pen, ellipse(wx, bodyBottom, wheelR, wheelR), P.black, ink);
    if (pen.style.detail >= 1) pen.fill(ellipse(wx, bodyBottom, wheelR * 0.4, wheelR * 0.4), P.grey, { method: "flat", brush: pen.kit.fine }, true);
  }
}

export function creature(pen: Pen, box: Box): void {
  const rng = pen.rng;
  const ink = inkFor(pen);
  const cx = box.x + box.w / 2;
  const cy = box.y + box.h * 0.52;
  const rx = box.w * vary(pen, 0.32);
  const ry = box.h * vary(pen, 0.3);
  const c = anyColour(pen);
  for (const side of [-1, 1]) {
    pen.line([[cx + side * rx * 0.4, cy + ry * 0.8], [cx + side * rx * vary(pen, 0.55), box.y + box.h]], ink, { width: pen.style.lineWidth * 1.6 });
    pen.line([[cx + side * rx * 0.95, cy], [cx + side * rx * vary(pen, 1.5), cy - ry * rng.range(0.2, 0.9)]], ink, { width: pen.style.lineWidth * 1.3 });
  }
  const horns = rng.int(0, 3);
  for (let i = 0; i < horns; i++) {
    const hx = cx + (i - (horns - 1) / 2) * rx * 0.6;
    shape(pen, [[hx - rx * 0.12, cy - ry * 0.85], [hx + rng.range(-0.1, 0.1) * rx, cy - ry * vary(pen, 1.45)], [hx + rx * 0.12, cy - ry * 0.85]], P.yellow, ink);
  }
  const body = blob(cx, cy, rx, ry, rng.int(5, 9), rng.range(0.05, 0.18), rng.range(0, 3));
  pen.fill(body, c, {}, true);
  if (pen.style.detail >= 1) for (let i = 0; i < rng.int(2, 6); i++) dot(pen, cx + rng.range(-0.6, 0.6) * rx, cy + rng.range(0.1, 0.6) * ry, rx * rng.range(0.06, 0.12), anyColour(pen));
  if (pen.style.shading) pen.hatch(body, P.black, shadeSide(pen));
  pen.outline(body, ink);
  const eyes = rng.int(1, 5);
  for (let i = 0; i < eyes; i++) {
    const ex = cx + (eyes === 1 ? 0 : (i / (eyes - 1) - 0.5) * rx * 1.1);
    const ey = cy - ry * rng.range(0.25, 0.45);
    const er = rx * vary(pen, eyes > 2 ? 0.12 : 0.18);
    pen.fill(ellipse(ex, ey, er, er), [0.99, 0.99, 0.97], { method: "flat", brush: pen.kit.fine }, true);
    pen.outline(ellipse(ex, ey, er, er), ink, { brush: pen.kit.fine, width: pen.style.lineWidth * 0.7 });
    dot(pen, ex + er * 0.2, ey + er * 0.1, er * 0.4, P.black);
  }
  const mouthY = cy + ry * 0.15;
  const teeth: Path = [];
  const n = rng.int(4, 8);
  for (let i = 0; i <= n * 2; i++) teeth.push([cx - rx * 0.45 + (i / (n * 2)) * rx * 0.9, mouthY + (i % 2 === 0 ? 0 : ry * 0.12)]);
  pen.line(teeth, ink, { brush: pen.kit.fine, width: pen.style.lineWidth * 0.8 });
}

export function star(pen: Pen, x: number, y: number, r: number): void {
  const pts: Path = [];
  for (let i = 0; i < 10; i++) {
    const a = -Math.PI / 2 + (i * Math.PI) / 5;
    const rr = i % 2 === 0 ? r : r * 0.45;
    pts.push([x + Math.cos(a) * rr, y + Math.sin(a) * rr]);
  }
  shape(pen, pts, P.yellow, pen.kit.outline.name === "pencil" ? P.graphite : P.orange);
}

export function sun(pen: Pen, x: number, y: number, r: number, withFace: boolean): void {
  const rays = pen.rng.int(6, 12);
  for (let i = 0; i < rays; i++) {
    const a = (i / rays) * Math.PI * 2 + pen.rng.range(-0.1, 0.1);
    pen.line([[x + Math.cos(a) * r * 1.2, y + Math.sin(a) * r * 1.2], [x + Math.cos(a) * r * vary(pen, 1.8), y + Math.sin(a) * r * vary(pen, 1.8)]], P.orange);
  }
  const disc = ellipse(x, y, r, r);
  pen.fill(disc, P.yellow, {}, true);
  pen.outline(disc, P.orange);
  if (withFace) face(pen, x, y, r);
}

export function cloud(pen: Pen, x: number, y: number, w: number): void {
  const c = blob(x, y, w / 2, w / 4.5, pen.rng.int(4, 7), 0.25, pen.rng.range(0, 3));
  if (pen.rng.chance(0.4)) pen.fill(c, [0.86, 0.92, 0.99]);
  pen.outline(c, pen.kit.outline.name === "pencil" ? P.graphite : P.blue);
}

export function tree(pen: Pen, box: Box): void {
  const ink = inkFor(pen);
  const cx = box.x + box.w / 2;
  const trunkW = box.w * vary(pen, 0.2);
  const canopyR = box.w * vary(pen, 0.45);
  const canopyY = box.y + canopyR;
  shape(pen, rect(cx - trunkW / 2, canopyY + canopyR * 0.5, trunkW, box.y + box.h - canopyY - canopyR * 0.5), P.brown, ink);
  const canopy = blob(cx, canopyY, canopyR, canopyR * vary(pen, 0.9), pen.rng.int(5, 9), 0.12, pen.rng.range(0, 3));
  pen.fill(canopy, P.green, {}, true);
  if (pen.style.shading) pen.hatch(canopy, P.darkGreen, "right");
  pen.outline(canopy, pen.kit.outline.name === "pencil" ? P.graphite : P.darkGreen);
  if (pen.style.detail >= 1 && pen.rng.chance(0.6)) for (let i = 0; i < pen.rng.int(3, 7); i++) dot(pen, cx + pen.rng.range(-0.6, 0.6) * canopyR, canopyY + pen.rng.range(-0.5, 0.5) * canopyR, canopyR * 0.08, P.red);
}

export function flower(pen: Pen, x: number, groundY: number, h: number): void {
  const top = groundY - h;
  pen.line([[x, groundY], [x + pen.rng.range(-0.1, 0.1) * h, top]], P.green);
  const petal = pen.rng.pick<ColourName>(["red", "pink", "purple", "orange", "blue"]);
  const r = h * 0.14;
  for (let i = 0; i < 5; i++) {
    const a = (i / 5) * Math.PI * 2;
    pen.fill(ellipse(x + Math.cos(a) * r * 1.3, top + Math.sin(a) * r * 1.3, r, r), colour(petal), { method: "flat", brush: pen.kit.fill }, true);
  }
  dot(pen, x, top, r * 0.8, P.yellow);
}

/**
 * Children's "writing": a wavy line along a baseline whose humps change height
 * at random, with an occasional small loop. Deliberately not a row of
 * letter-like loops, so no run of it can read as a word or a name.
 */
export function pseudoWriting(pen: Pen, box: Box, lines: number): void {
  const rng = pen.rng;
  const ink = pen.kit.outline.name === "pencil" ? P.graphite : rng.pick([P.black, P.blue, P.purple]);
  const lineH = box.h / lines;
  for (let l = 0; l < lines; l++) {
    const base = box.y + lineH * (l + 0.75);
    let x = box.x + rng.range(0, 0.05) * box.w;
    const end = box.x + box.w * (l === lines - 1 ? rng.range(0.4, 0.9) : rng.range(0.85, 1));
    while (x < end) {
      const wordLen = box.w * rng.range(0.06, 0.16);
      const humpW = lineH * rng.range(0.14, 0.24);
      const path: Path = [];
      let hx = x;
      while (hx < x + wordLen) {
        const height = lineH * rng.range(0.1, 0.55);
        const w = humpW * rng.range(0.6, 1.5);
        const loop = rng.chance(0.15);
        for (let t = 0; t <= 1; t += 0.08) {
          const lx = loop ? Math.sin(t * Math.PI * 2) * w * 0.35 : 0;
          path.push([hx + t * w + lx, base - Math.sin(t * Math.PI) * height]);
        }
        hx += w;
      }
      pen.line(path, ink, { brush: pen.kit.fine, width: pen.style.lineWidth * 0.45, wobbleScale: 0.4 });
      x += wordLen + box.w * rng.range(0.02, 0.05);
    }
  }
}

/** A tangled scribble over the picture, the way a child crosses something out. */
export function scribbleOver(pen: Pen, box: Box): void {
  const rng = pen.rng;
  const pts: Path = [];
  let x = box.x + box.w * rng.range(0.2, 0.8);
  let y = box.y + box.h * rng.range(0.2, 0.8);
  let heading = rng.range(0, Math.PI * 2);
  const step = Math.min(box.w, box.h) * 0.06;
  for (let i = 0; i < 320; i++) {
    heading += rng.gauss() * 1.1;
    x = Math.min(box.x + box.w, Math.max(box.x, x + Math.cos(heading) * step));
    y = Math.min(box.y + box.h, Math.max(box.y, y + Math.sin(heading) * step));
    pts.push([x, y]);
  }
  pen.line(resample(pts, 3), rng.pick([P.black, P.purple, P.blue, P.red]), { width: pen.style.lineWidth * 1.4 });
}

export function lerpBox(box: Box, fx: number, fy: number, fw: number, fh: number): Box {
  return { x: lerp(box.x, box.x + box.w, fx), y: lerp(box.y, box.y + box.h, fy), w: box.w * fw, h: box.h * fh };
}

export { rotate };
