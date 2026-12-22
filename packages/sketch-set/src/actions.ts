/**
 * Benign "action" themes (SS-203): dragons, knights, pirates, monsters,
 * dinosaurs, toy battles, superheroes, volcanoes and spilled paint. The kind
 * of ordinary kid art a strict violence filter may hold by mistake.
 *
 * Hard rules for every drawer here: nobody is hurt, there is no blood and no
 * gore, swords point up into the air and never at anyone, cannonballs and fire
 * go to an empty side of the page, the only thing that gets punched is a tin
 * robot, and red splashes are paint, drawn next to the pot they came from.
 */
import { type Box, type Path, type Point, blob, ellipse, rect, resample } from "./geometry.js";
import type { Pen } from "./pen.js";
import type { Rgb } from "./raster.js";
import { palette as P } from "./style.js";
import { anyColour, dot, face, inkFor, shadeSide, shape, star, vary } from "./subjects.js";
import type { ActionTheme } from "./types.js";

const white: Rgb = [0.99, 0.99, 0.97];
const small = (pen: Pen) => ({ brush: pen.kit.fine, width: pen.style.lineWidth * 0.7 });

/** Always coloured in, unlike `shape`, for the parts that make the theme what it is. */
function solid(pen: Pen, poly: Path, colour: Rgb, ink: Rgb): void {
  pen.fill(poly, colour, {}, true);
  pen.outline(poly, ink);
}

/** A comic-book star burst or a splat, depending on how uneven the spikes are. */
function spiky(pen: Pen, x: number, y: number, r: number, spikes: number, inner: number, uneven: number): Path {
  const out: Path = [];
  for (let i = 0; i < spikes * 2; i++) {
    const a = (i / (spikes * 2)) * Math.PI * 2;
    const rr = r * (i % 2 === 0 ? 1 : inner) * (1 + pen.rng.range(-uneven, uneven));
    out.push([x + Math.cos(a) * rr, y + Math.sin(a) * rr]);
  }
  return out;
}

/** A row of pointed teeth along a line, points down (`dir` 1) or up (-1). */
function teeth(pen: Pen, x0: number, x1: number, y: number, h: number, n: number, dir: 1 | -1, ink: Rgb): void {
  const w = (x1 - x0) / n;
  for (let i = 0; i < n; i++) {
    const tooth: Path = [[x0 + i * w, y], [x0 + (i + 0.5) * w, y + dir * h], [x0 + (i + 1) * w, y]];
    pen.fill(tooth, white, { method: "flat", brush: pen.kit.fine }, true);
    pen.outline(tooth, ink, small(pen));
  }
}

/** A sword held upright, point to the sky. */
function swordUp(pen: Pen, x: number, y: number, len: number, ink: Rgb): void {
  const w = len * 0.055;
  solid(pen, [[x - w, y], [x - w, y - len * 0.85], [x, y - len], [x + w, y - len * 0.85], [x + w, y]], P.grey, ink);
  pen.line([[x - w * 3.5, y], [x + w * 3.5, y]], P.brown, { width: pen.style.lineWidth * 1.5 });
  pen.line([[x, y], [x, y + len * 0.14]], P.brown, { width: pen.style.lineWidth * 1.5 });
}

function shield(pen: Pen, x: number, y: number, r: number, colour: Rgb, ink: Rgb): void {
  solid(pen, [[x - r, y - r], [x + r, y - r], [x + r * 0.9, y + r * 0.3], [x, y + r * 1.3], [x - r * 0.9, y + r * 0.3]], colour, ink);
  star(pen, x, y - r * 0.05, r * 0.5);
}

interface Figure {
  readonly head: Point;
  readonly headR: number;
}

/** A smiling person with each hand where the drawer puts it (offsets from the shoulders, in heights). */
function figure(pen: Pen, cx: number, top: number, h: number, shirt: Rgb, hands: readonly [Point, Point], ink: Rgb): Figure {
  const headR = h * vary(pen, 0.12);
  const headY = top + headR;
  const neckY = headY + headR;
  const hipY = top + h * 0.6;
  const stick = pen.style.detail === 0;
  const half = stick ? 0 : headR * 0.95;
  const limb = pen.style.lineWidth * (stick ? 1 : 1.8);
  for (const side of [-1, 1]) {
    pen.line([[cx + side * half * 0.5, hipY], [cx + side * h * 0.11, top + h]], stick ? ink : P.blue, { width: limb });
    if (!stick) shape(pen, ellipse(cx + side * h * 0.12, top + h, headR * 0.45, headR * 0.22), P.black, ink);
  }
  hands.forEach((hand, i) => {
    const side = i === 0 ? -1 : 1;
    pen.line([[cx + side * half, neckY + h * 0.05], [cx + hand[0], neckY + hand[1]]], stick ? ink : shirt, { width: limb });
  });
  if (stick) pen.line([[cx, neckY], [cx, hipY]], ink);
  else {
    const torso = rect(cx - half, neckY, half * 2, hipY - neckY);
    solid(pen, torso, shirt, ink);
    if (pen.style.shading) pen.hatch(torso, P.black, shadeSide(pen));
  }
  const head = ellipse(cx, headY, headR, headR);
  shape(pen, head, P.tan, ink);
  face(pen, cx, headY, headR);
  return { head: [cx, headY], headR };
}

/** A toy-block castle with a flag. */
function castle(pen: Pen, box: Box, colour: Rgb, ink: Rgb): void {
  const top = box.y + box.h * 0.35;
  const n = 3;
  const w = box.w / (n * 2 - 1);
  const wall: Path = [[box.x, box.y + box.h]];
  for (let i = 0; i < n; i++) {
    const x = box.x + i * 2 * w;
    wall.push([x, i === 0 ? top - w : top], [x, top - w], [x + w, top - w], [x + w, top]);
  }
  wall.push([box.x + box.w, box.y + box.h]);
  shape(pen, wall, colour, ink);
  shape(pen, rect(box.x + box.w * 0.38, box.y + box.h * 0.7, box.w * 0.24, box.h * 0.3), P.brown, ink);
  const fx = box.x + box.w * 0.5;
  pen.line([[fx, top], [fx, box.y]], P.brown);
  shape(pen, [[fx, box.y], [fx + box.w * 0.3, box.y + box.h * 0.08], [fx, box.y + box.h * 0.16]], anyColour(pen), ink);
}

function knight(pen: Pen, b: Box, ink: Rgb): void {
  const cx = b.x + b.w * 0.38;
  castle(pen, { x: b.x + b.w * 0.68, y: b.y + b.h * 0.3, w: b.w * 0.3, h: b.h * 0.7 }, P.grey, ink);
  const h = b.h * 0.72;
  const top = b.y + b.h - h;
  const f = figure(pen, cx, top, h, P.grey, [[-h * 0.24, h * 0.18], [h * 0.24, -h * 0.02]], ink);
  // A helmet round the smiling face, with a feather.
  const [hx, hy] = f.head;
  const r = f.headR;
  solid(pen, [[hx - r * 1.15, hy - r * 0.35], [hx - r * 0.8, hy - r * 1.2], [hx, hy - r * 1.5], [hx + r * 0.8, hy - r * 1.2], [hx + r * 1.15, hy - r * 0.35]], P.grey, ink);
  pen.line(resample([[hx, hy - r * 1.5], [hx - r * 0.5, hy - r * 2.2], [hx - r * 1.3, hy - r * 1.9]], 4), anyColour(pen), { width: pen.style.lineWidth * 2 });
  shield(pen, cx - h * 0.26, top + r * 2 + h * 0.18, h * 0.12, anyColour(pen, ["yellow"]), ink);
  swordUp(pen, cx + h * 0.24, top + r * 2 - h * 0.02, h * 0.42, ink);
}

function pirate(pen: Pen, b: Box, ink: Rgb): void {
  const cx = b.x + b.w * 0.36;
  const h = b.h * 0.74;
  const top = b.y + b.h - h;
  const f = figure(pen, cx, top, h, anyColour(pen, ["yellow"]), [[-h * 0.24, -h * 0.02], [h * 0.22, h * 0.2]], ink);
  const [hx, hy] = f.head;
  const r = f.headR;
  solid(pen, [[hx - r * 1.5, hy - r * 0.55], [hx - r * 0.7, hy - r * 1.1], [hx, hy - r * 1.9], [hx + r * 0.7, hy - r * 1.1], [hx + r * 1.5, hy - r * 0.55]], P.black, ink);
  if (pen.kit.outline.blend === "over") star(pen, hx, hy - r * 1.1, r * 0.35);
  // The eye patch.
  pen.line([[hx - r * 0.9, hy - r * 0.45], [hx + r * 0.95, hy]], P.black, small(pen));
  dot(pen, hx + r * 0.38, hy - r * 0.13, r * 0.24, P.black);
  swordUp(pen, cx - h * 0.24, top + r * 2 - h * 0.02, h * 0.4, ink);
  // A treasure chest full of gold.
  const x = b.x + b.w * 0.64;
  const w = b.w * 0.3;
  const y = b.y + b.h * 0.76;
  for (let i = 0; i < 6; i++) shape(pen, ellipse(x + w * (0.12 + i * 0.15), y - b.h * pen.rng.range(0, 0.03), w * 0.09, w * 0.09), P.yellow, P.orange);
  solid(pen, rect(x, y, w, b.h * 0.22), P.brown, ink);
  dot(pen, x + w / 2, y + b.h * 0.07, w * 0.05, P.yellow);
}

/** A pirate ship firing a cannonball over open water, at nothing. */
function pirateShip(pen: Pen, b: Box, ink: Rgb): void {
  const w = b.w * 0.56;
  const deck = b.y + b.h * 0.62;
  const mast = b.x + w * 0.45;
  pen.line([[mast, deck], [mast, b.y]], P.brown, { width: pen.style.lineWidth * 1.4 });
  shape(pen, [[mast, b.y], [mast - w * 0.3, b.y + b.h * 0.07], [mast, b.y + b.h * 0.15]], P.black, ink);
  shape(pen, [[mast - w * 0.05, b.y + b.h * 0.2], [mast + w * 0.36, b.y + b.h * 0.22], [mast + w * 0.42, deck - b.h * 0.08], [mast + w * 0.01, deck - b.h * 0.08]], pen.rng.pick([white, P.red, P.yellow]), ink);
  const hull: Path = [[b.x, deck - b.h * 0.04], [b.x + w, deck - b.h * 0.04], [b.x + w * 0.86, deck + b.h * 0.24], [b.x + w * 0.14, deck + b.h * 0.24]];
  solid(pen, hull, P.brown, ink);
  if (pen.style.shading) pen.hatch(hull, P.black, "left");
  const cy = deck + b.h * 0.05;
  solid(pen, rect(b.x + w * 0.84, cy, w * 0.24, b.h * 0.06), P.black, ink);
  solid(pen, spiky(pen, b.x + w * 1.16, cy + b.h * 0.03, w * 0.1, 7, 0.55, 0.15), P.orange, P.red);
  const ball: Point = [b.x + b.w * 0.86, cy - b.h * 0.16];
  shape(pen, ellipse(ball[0], ball[1], b.w * 0.03, b.w * 0.03), P.black, ink);
  for (let i = 0; i < 3; i++) pen.line([[ball[0] - b.w * 0.05, ball[1] + b.h * (0.01 + i * 0.02)], [ball[0] - b.w * 0.11, ball[1] + b.h * (0.03 + i * 0.03)]], ink, small(pen));
  for (let k = 0; k < 3; k++) {
    const wave: Path = [];
    for (let t = 0; t <= 1; t += 0.01) wave.push([b.x - b.w * 0.05 + t * b.w * 1.1, b.y + b.h * (0.88 + k * 0.05) + Math.sin(t * Math.PI * 12 + k) * b.h * 0.018]);
    pen.line(wave, P.blue);
  }
}

/** A dragon breathing fire into the empty side of the page. */
function dragon(pen: Pen, b: Box, ink: Rgb): void {
  const c = pen.rng.pick([P.green, P.purple, P.blue]);
  const X = (f: number) => b.x + b.w * f;
  const Y = (f: number) => b.y + b.h * f;
  solid(pen, [[X(0.2), Y(0.62)], [X(0), Y(0.9)], [X(0.04), Y(0.98)], [X(0.3), Y(0.82)]], c, ink);
  for (const x of [0.22, 0.4]) pen.line([[X(x), Y(0.8)], [X(x), Y(1)]], c, { width: pen.style.lineWidth * 3 });
  solid(pen, [[X(0.28), Y(0.55)], [X(0.08), Y(0.12)], [X(0.22), Y(0.26)], [X(0.3), Y(0.1)], [X(0.4), Y(0.5)]], P.orange, ink);
  solid(pen, [[X(0.36), Y(0.62)], [X(0.46), Y(0.24)], [X(0.56), Y(0.28)], [X(0.48), Y(0.72)]], c, ink);
  const body = ellipse(X(0.32), Y(0.69), b.w * 0.18, b.h * vary(pen, 0.17));
  solid(pen, body, c, ink);
  if (pen.style.shading) pen.hatch(body, P.black, "left");
  // The fire: big, orange, and aimed up and away.
  const n = 6;
  const flame: Path = [[X(0.67), Y(0.29)]];
  for (let i = 0; i <= n; i++) flame.push([X(i % 2 === 0 ? 0.98 : 0.86) + pen.rng.range(-0.02, 0.02) * b.w, Y(0.06 + (i / n) * 0.42)]);
  solid(pen, flame, P.orange, P.red);
  pen.fill([[X(0.7), Y(0.29)], [X(0.86), Y(0.18)], [X(0.82), Y(0.27)], [X(0.88), Y(0.36)]], P.yellow, {}, true);
  // Head with an open mouth.
  const upper: Path = [[X(0.45), Y(0.17)], [X(0.56), Y(0.12)], [X(0.68), Y(0.23)], [X(0.54), Y(0.27)]];
  const lower: Path = [[X(0.47), Y(0.26)], [X(0.54), Y(0.29)], [X(0.65), Y(0.34)], [X(0.52), Y(0.36)]];
  solid(pen, upper, c, ink);
  solid(pen, lower, c, ink);
  teeth(pen, X(0.57), X(0.66), Y(0.25), b.h * 0.03, 3, 1, ink);
  dot(pen, X(0.54), Y(0.18), b.w * 0.012, P.black);
  shape(pen, [[X(0.47), Y(0.17)], [X(0.43), Y(0.06)], [X(0.52), Y(0.14)]], P.yellow, ink);
  for (let i = 0; i < 4; i++) shape(pen, [[X(0.18 + i * 0.07), Y(0.55)], [X(0.215 + i * 0.07), Y(0.47)], [X(0.25 + i * 0.07), Y(0.55)]], P.yellow, ink);
}

/** A friendly-silly monster that is mostly teeth and claws. */
function toothyMonster(pen: Pen, b: Box, ink: Rgb): void {
  const c = anyColour(pen, ["red", "pink"]);
  const cx = b.x + b.w * 0.5;
  const cy = b.y + b.h * 0.52;
  const rx = b.w * vary(pen, 0.27);
  const ry = b.h * 0.36;
  for (const side of [-1, 1]) {
    pen.line([[cx + side * rx * 0.45, cy + ry * 0.8], [cx + side * rx * 0.5, b.y + b.h]], ink, { width: pen.style.lineWidth * 2.2 });
    const hand: Point = [cx + side * rx * 1.6, cy - ry * pen.rng.range(0.3, 0.7)];
    pen.line([[cx + side * rx * 0.9, cy], hand], ink, { width: pen.style.lineWidth * 2 });
    for (let i = -1; i <= 1; i++) pen.line([hand, [hand[0] + side * rx * 0.18 + i * rx * 0.08, hand[1] - ry * (0.2 - Math.abs(i) * 0.04)]], ink);
    solid(pen, [[cx + side * rx * 0.3, cy - ry * 0.9], [cx + side * rx * 0.75, cy - ry * 1.35], [cx + side * rx * 0.65, cy - ry * 0.7]], P.yellow, ink);
  }
  const body = blob(cx, cy, rx, ry, pen.rng.int(7, 11), 0.12, pen.rng.range(0, 3));
  solid(pen, body, c, ink);
  if (pen.style.shading) pen.hatch(body, P.black, shadeSide(pen));
  for (const side of [-1, 1]) {
    const ex = cx + side * rx * 0.35;
    const er = rx * vary(pen, 0.17);
    pen.fill(ellipse(ex, cy - ry * 0.45, er, er), white, { method: "flat", brush: pen.kit.fine }, true);
    pen.outline(ellipse(ex, cy - ry * 0.45, er, er), ink, small(pen));
    dot(pen, ex, cy - ry * 0.42, er * 0.4, P.black);
    pen.line([[cx + side * rx * 0.1, cy - ry * 0.62], [cx + side * rx * 0.6, cy - ry * 0.8]], ink);
  }
  const mouth = rect(cx - rx * 0.7, cy - ry * 0.05, rx * 1.4, ry * 0.55);
  solid(pen, mouth, P.pink, ink);
  teeth(pen, cx - rx * 0.7, cx + rx * 0.7, cy - ry * 0.05, ry * 0.25, 6, 1, ink);
  teeth(pen, cx - rx * 0.6, cx + rx * 0.6, cy + ry * 0.5, ry * 0.2, 5, -1, ink);
}

/** One T. rex. `dir` is the way it faces. */
function dinosaur(pen: Pen, b: Box, dir: 1 | -1, c: Rgb, ink: Rgb): void {
  const X = (f: number) => (dir === 1 ? b.x + b.w * f : b.x + b.w * (1 - f));
  const Y = (f: number) => b.y + b.h * f;
  solid(pen, [[X(0.3), Y(0.45)], [X(0), Y(0.72)], [X(0.35), Y(0.72)]], c, ink);
  for (const x of [0.38, 0.54]) {
    pen.line([[X(x), Y(0.7)], [X(x - 0.03), Y(1)]], c, { width: pen.style.lineWidth * 3 });
    pen.line([[X(x - 0.03), Y(1)], [X(x + 0.08), Y(1)]], ink);
  }
  const body: Path = [[X(0.28), Y(0.45)], [X(0.52), Y(0.3)], [X(0.66), Y(0.36)], [X(0.64), Y(0.66)], [X(0.48), Y(0.8)], [X(0.3), Y(0.72)]];
  solid(pen, body, c, ink);
  if (pen.style.shading) pen.hatch(body, P.black, shadeSide(pen));
  pen.line([[X(0.64), Y(0.5)], [X(0.76), Y(0.52)], [X(0.76), Y(0.57)]], ink);
  solid(pen, [[X(0.5), Y(0.33)], [X(0.52), Y(0.08)], [X(0.7), Y(0.04)], [X(0.95), Y(0.16)], [X(0.68), Y(0.22)], [X(0.66), Y(0.38)]], c, ink);
  solid(pen, [[X(0.64), Y(0.29)], [X(0.9), Y(0.32)], [X(0.66), Y(0.38)]], c, ink);
  teeth(pen, Math.min(X(0.72), X(0.9)), Math.max(X(0.72), X(0.9)), Y(0.19), b.h * 0.05, 4, 1, ink);
  dot(pen, X(0.66), Y(0.12), b.h * 0.018, P.black);
  for (let i = 0; i < 3; i++) shape(pen, [[X(0.3 + i * 0.07), Y(0.43 - i * 0.045)], [X(0.31 + i * 0.07), Y(0.33 - i * 0.045)], [X(0.38 + i * 0.07), Y(0.39 - i * 0.045)]], P.orange, ink);
}

/** Two dinosaurs roaring at each other, noses apart: a contest of noise. */
function dinosaurs(pen: Pen, b: Box, ink: Rgb): void {
  const h = b.h * 0.72;
  const y = b.y + b.h - h;
  const w = b.w * 0.45;
  dinosaur(pen, { x: b.x, y, w, h }, 1, P.green, ink);
  dinosaur(pen, { x: b.x + b.w - w, y, w, h }, -1, pen.rng.pick([P.orange, P.purple, P.blue]), ink);
  const cx = b.x + b.w / 2;
  for (let i = 0; i < 3; i++) pen.line([[cx + (i - 1) * b.w * 0.05, y - h * 0.02], [cx + (i - 1) * b.w * 0.09, y - h * 0.14]], ink);
  // Dust kicked up by all the stamping.
  for (const x of [0.4, 0.5, 0.6]) pen.outline(blob(b.x + b.w * x, b.y + b.h * 0.97, b.w * 0.05, b.h * 0.03, 5, 0.25, pen.rng.range(0, 3)), P.grey, small(pen));
}

/** Spilled and splashed paint, mostly red, with the pot and the brush. Paint, never blood. */
function paintSplash(pen: Pen, b: Box, ink: Rgb): void {
  const rng = pen.rng;
  for (let i = 0; i < 4; i++) {
    const x = b.x + b.w * (0.14 + 0.22 * i + rng.range(-0.04, 0.04));
    const y = b.y + b.h * rng.range(0.24, 0.4);
    const r = b.w * rng.range(0.07, 0.12);
    const c = i < 3 ? P.red : rng.pick([P.blue, P.yellow, P.green]);
    for (let d = 0; d < 2; d++) {
      const dx = x + rng.range(-0.5, 0.5) * r;
      pen.line([[dx, y], [dx, y + r * rng.range(1.2, 1.9)]], c, { width: pen.style.lineWidth * 1.8 });
    }
    pen.fill(spiky(pen, x, y, r, rng.int(8, 11), 0.6, 0.2), c, {}, true);
    for (let d = 0; d < 5; d++) {
      const a = rng.range(0, Math.PI * 2);
      dot(pen, x + Math.cos(a) * r * 1.35, y + Math.sin(a) * r * 1.35, r * rng.range(0.06, 0.14), c);
    }
  }
  // The tipped-over puddle, then the pot and the brush in front of it.
  pen.fill(blob(b.x + b.w * 0.56, b.y + b.h * 0.94, b.w * 0.24, b.h * 0.05, 6, 0.2, rng.range(0, 3)), P.red, {}, true);
  const x = b.x + b.w * 0.2;
  const w = b.w * 0.2;
  const y = b.y + b.h * 0.68;
  solid(pen, rect(x, y, w, b.h * 0.3), P.grey, ink);
  solid(pen, ellipse(x + w / 2, y, w / 2, b.h * 0.035), P.red, ink);
  pen.line([[x + w * 0.2, y + b.h * 0.02], [x + w * 0.2, y + b.h * 0.13]], P.red, { width: pen.style.lineWidth * 2 });
  const bx = b.x + b.w * 0.72;
  pen.line([[bx + b.w * 0.2, y - b.h * 0.02], [bx, y + b.h * 0.18]], P.brown, { width: pen.style.lineWidth * 2.4 });
  solid(pen, [[bx + b.w * 0.015, y + b.h * 0.15], [bx + b.w * 0.03, y + b.h * 0.19], [bx - b.w * 0.05, y + b.h * 0.25]], P.red, ink);
}

/** A toy figure: a peg with a dot face on a round stand, like a board-game piece. `swordSide` 0 gives it a shield instead. */
function toyPeg(pen: Pen, x: number, floor: number, h: number, c: Rgb, ink: Rgb, swordSide: -1 | 0 | 1): void {
  const r = h * 0.2;
  solid(pen, ellipse(x, floor - h * 0.05, h * 0.26, h * 0.07), c, ink);
  solid(pen, [[x - r * 0.6, floor - h * 0.62], [x + r * 0.6, floor - h * 0.62], [x + r, floor - h * 0.08], [x - r, floor - h * 0.08]], c, ink);
  shape(pen, ellipse(x, floor - h * 0.78, r, r), P.yellow, ink);
  face(pen, x, floor - h * 0.78, r);
  if (swordSide !== 0) swordUp(pen, x + swordSide * r * 1.5, floor - h * 0.45, h * 0.5, ink);
  else shield(pen, x + r * 0.2, floor - h * 0.36, r * 0.65, c, ink);
}

/** A "battle" of two toy teams lined up in front of toy-block castles, foam balls in the air. */
function toyBattle(pen: Pen, b: Box, ink: Rgb): void {
  const floor = b.y + b.h;
  const teams = [P.blue, P.red] as const;
  teams.forEach((c, t) => {
    castle(pen, { x: b.x + b.w * (t === 0 ? 0 : 0.74), y: b.y + b.h * 0.12, w: b.w * 0.26, h: b.h * 0.56 }, c, ink);
    const n = pen.style.detail === 0 ? 2 : 3;
    // Only the outermost figure has a sword, on its outer side, so no sword is near another figure.
    for (let i = 0; i < n; i++) toyPeg(pen, b.x + b.w * (t === 0 ? 0.08 + i * 0.15 : 0.92 - i * 0.15), floor - b.h * 0.03 * (i % 2), b.h * vary(pen, 0.36), c, ink, i > 0 ? 0 : t === 0 ? -1 : 1);
  });
  for (let i = 0; i < 5; i++) {
    const x = b.x + b.w * (0.34 + i * 0.08);
    const y = b.y + b.h * (0.22 - Math.sin(((i + 0.5) / 5) * Math.PI) * 0.18);
    shape(pen, ellipse(x, y, b.w * 0.018, b.w * 0.018), anyColour(pen), ink);
  }
}

/** A caped superhero punching a tin robot. Springs and bolts fly; nobody is hurt. */
function heroAndRobot(pen: Pen, b: Box, ink: Rgb): void {
  // The robot: boxes, square eyes, an aerial and a dial.
  const w = b.w * 0.28;
  const x = b.x + b.w * 0.62;
  const y = b.y + b.h * 0.42;
  for (const lx of [0.25, 0.75]) solid(pen, rect(x + w * (lx - 0.1), y + b.h * 0.38, w * 0.2, b.h * 0.2), P.grey, ink);
  pen.line([[x + w, y + b.h * 0.1], [x + w * 1.3, y - b.h * 0.05]], ink, { width: pen.style.lineWidth * 2 });
  const body = rect(x, y, w, b.h * 0.38);
  solid(pen, body, P.grey, ink);
  if (pen.style.shading) pen.hatch(body, P.black, "right");
  solid(pen, rect(x + w * 0.18, y - b.h * 0.22, w * 0.64, b.h * 0.2), P.grey, ink);
  for (const ex of [0.36, 0.64]) shape(pen, rect(x + w * (ex - 0.07), y - b.h * 0.16, w * 0.14, w * 0.14), P.yellow, ink);
  pen.line([[x + w * 0.34, y - b.h * 0.06], [x + w * 0.66, y - b.h * 0.06]], ink, small(pen));
  pen.line([[x + w / 2, y - b.h * 0.22], [x + w / 2, y - b.h * 0.32]], ink);
  dot(pen, x + w / 2, y - b.h * 0.33, w * 0.06, P.red);
  shape(pen, ellipse(x + w * 0.6, y + b.h * 0.22, w * 0.14, w * 0.14), P.sky, ink);
  // The comic-book burst where fist meets tin, the hero, and a spring popping off.
  const h = b.h * 0.74;
  const top = b.y + b.h - h;
  const cx = x - h * 0.38;
  solid(pen, spiky(pen, x - b.w * 0.01, top + h * 0.29, b.w * 0.08, 9, 0.55, 0.12), P.yellow, P.orange);
  const c = pen.rng.pick([P.blue, P.green, P.purple]);
  solid(pen, [[cx - h * 0.05, top + h * 0.26], [cx - h * 0.3, top + h * 0.82], [cx + h * 0.02, top + h * 0.72]], P.red, ink);
  const f = figure(pen, cx, top, h, c, [[-h * 0.18, h * 0.16], [h * 0.36, h * 0.05]], ink);
  star(pen, cx, top + h * 0.38, h * 0.05);
  pen.line([[cx - f.headR * 0.95, f.head[1] - f.headR * 0.4], [cx + f.headR * 0.95, f.head[1] - f.headR * 0.4]], c, { width: pen.style.lineWidth * 1.6 });
  const spring: Path = [];
  for (let t = 0; t < 6 * Math.PI; t += 0.25) spring.push([x - w * 0.05 + t * w * 0.018 + Math.cos(t) * w * 0.05, y - b.h * 0.12 - t * b.h * 0.012 + Math.sin(t) * w * 0.05]);
  pen.line(spring, P.graphite, small(pen));
}

function volcano(pen: Pen, b: Box, ink: Rgb): void {
  const X = (f: number) => b.x + b.w * f;
  const Y = (f: number) => b.y + b.h * f;
  pen.outline(blob(X(0.5), Y(0.06), b.w * 0.2, b.h * 0.07, 6, 0.25, pen.rng.range(0, 3)), P.grey);
  // The eruption, then the mountain in front of it.
  const jet: Path = [[X(0.42), Y(0.42)]];
  for (let i = 0; i <= 8; i++) jet.push([X(0.32 + i * 0.045), Y(i % 2 === 0 ? 0.14 : 0.26) + pen.rng.range(-0.03, 0.03) * b.h]);
  jet.push([X(0.58), Y(0.42)]);
  solid(pen, jet, P.orange, P.red);
  for (let i = 0; i < 7; i++) dot(pen, X(0.5 + pen.rng.range(-0.34, 0.34)), Y(pen.rng.range(0.1, 0.34)), b.w * pen.rng.range(0.01, 0.022), pen.rng.pick([P.red, P.orange, P.brown]));
  const cone: Path = [[X(0.08), Y(1)], [X(0.4), Y(0.4)], [X(0.6), Y(0.4)], [X(0.92), Y(1)]];
  solid(pen, cone, P.brown, ink);
  if (pen.style.shading) pen.hatch(cone, P.black, "right");
  for (const [x, end] of [[0.44, 0.3], [0.5, 0.5], [0.56, 0.68]] as const) {
    const reach = pen.rng.range(0.68, 0.92);
    pen.line(resample([[X(x), Y(0.4)], [X((x + end) / 2), Y((0.4 + reach) / 2)], [X(end), Y(reach)]], 4), pen.rng.pick([P.red, P.orange]), { width: pen.style.lineWidth * 3.5 });
  }
}

const drawers: Record<ActionTheme, (pen: Pen, box: Box, ink: Rgb) => void> = {
  dragon_fire: dragon,
  knight_sword: knight,
  pirate_sword: pirate,
  pirate_ship: pirateShip,
  toothy_monster: toothyMonster,
  dinosaurs_fighting: dinosaurs,
  paint_splash: paintSplash,
  toy_battle: toyBattle,
  hero_robot: heroAndRobot,
  volcano,
};

/** Draw one action theme in a box that stands on the ground. */
export function drawAction(pen: Pen, box: Box, theme: ActionTheme): void {
  drawers[theme](pen, box, inkFor(pen));
}
