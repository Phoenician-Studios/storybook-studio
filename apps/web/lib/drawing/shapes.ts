import type { DrawingContext } from "./render";
import type { ShapeKind, StickerKind } from "./types";

/**
 * Shapes and stickers, drawn with plain canvas paths in a unit square
 * (-0.5 to 0.5) that the renderer scales to the item's size. Stickers are
 * our own simple artwork: no characters, logos or anyone else's pictures.
 */

export const shapeLabels: Readonly<Record<ShapeKind, string>> = {
  circle: "Circle",
  square: "Square",
  triangle: "Triangle",
  star: "Star",
  heart: "Heart",
};

export const stickerLabels: Readonly<Record<StickerKind, string>> = {
  sun: "Sun",
  cloud: "Cloud",
  flower: "Flower",
  tree: "Tree",
  rainbow: "Rainbow",
  moon: "Moon",
};

export function traceShape(ctx: DrawingContext, shape: ShapeKind): void {
  ctx.beginPath();
  switch (shape) {
    case "circle":
      ctx.arc(0, 0, 0.5, 0, Math.PI * 2);
      break;
    case "square":
      ctx.rect(-0.45, -0.45, 0.9, 0.9);
      break;
    case "triangle":
      ctx.moveTo(0, -0.47);
      ctx.lineTo(0.5, 0.4);
      ctx.lineTo(-0.5, 0.4);
      ctx.closePath();
      break;
    case "star":
      traceStar(ctx, 0.5, 0.21);
      break;
    case "heart":
      ctx.moveTo(0, 0.42);
      ctx.bezierCurveTo(-0.55, 0.05, -0.5, -0.45, 0, -0.18);
      ctx.bezierCurveTo(0.5, -0.45, 0.55, 0.05, 0, 0.42);
      ctx.closePath();
      break;
  }
}

function traceStar(ctx: DrawingContext, outer: number, inner: number): void {
  for (let i = 0; i < 10; i++) {
    const r = i % 2 === 0 ? outer : inner;
    const a = -Math.PI / 2 + (i * Math.PI) / 5;
    const x = Math.cos(a) * r;
    const y = Math.sin(a) * r + 0.04;
    if (i === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  }
  ctx.closePath();
}

const fillCircle = (ctx: DrawingContext, x: number, y: number, r: number, color: string) => {
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.arc(x, y, r, 0, Math.PI * 2);
  ctx.fill();
};

export function drawSticker(ctx: DrawingContext, sticker: StickerKind): void {
  ctx.lineCap = "round";
  switch (sticker) {
    case "sun":
      ctx.strokeStyle = "#F4B23E";
      ctx.lineWidth = 0.06;
      for (let i = 0; i < 8; i++) {
        const a = (i * Math.PI) / 4;
        ctx.beginPath();
        ctx.moveTo(Math.cos(a) * 0.32, Math.sin(a) * 0.32);
        ctx.lineTo(Math.cos(a) * 0.48, Math.sin(a) * 0.48);
        ctx.stroke();
      }
      fillCircle(ctx, 0, 0, 0.25, "#F4B23E");
      break;
    case "cloud":
      fillCircle(ctx, -0.22, 0.08, 0.2, "#DCE6F2");
      fillCircle(ctx, 0.22, 0.08, 0.2, "#DCE6F2");
      fillCircle(ctx, 0, -0.05, 0.27, "#DCE6F2");
      ctx.fillStyle = "#DCE6F2";
      ctx.beginPath();
      ctx.rect(-0.22, 0.05, 0.44, 0.23);
      ctx.fill();
      break;
    case "flower":
      ctx.strokeStyle = "#3E8A33";
      ctx.lineWidth = 0.05;
      ctx.beginPath();
      ctx.moveTo(0, 0.05);
      ctx.lineTo(0, 0.48);
      ctx.stroke();
      for (let i = 0; i < 5; i++) {
        const a = -Math.PI / 2 + (i * 2 * Math.PI) / 5;
        fillCircle(ctx, Math.cos(a) * 0.17, -0.12 + Math.sin(a) * 0.17, 0.13, "#E8613C");
      }
      fillCircle(ctx, 0, -0.12, 0.1, "#F4B23E");
      break;
    case "tree":
      ctx.fillStyle = "#8A5A2B";
      ctx.beginPath();
      ctx.rect(-0.07, 0.05, 0.14, 0.43);
      ctx.fill();
      fillCircle(ctx, 0, -0.12, 0.33, "#3E8A33");
      break;
    case "rainbow": {
      const bands = ["#E8613C", "#F4B23E", "#3E8A33", "#2C6FA3", "#5B3FB8"];
      ctx.lineWidth = 0.07;
      bands.forEach((color, i) => {
        ctx.strokeStyle = color;
        ctx.beginPath();
        ctx.arc(0, 0.3, 0.45 - i * 0.07, Math.PI, 0);
        ctx.stroke();
      });
      break;
    }
    case "moon": {
      // A crescent: the outer circle's left edge, then back along a second circle 0.2 to the right.
      const r = 0.42;
      const d = 0.2;
      const tip = Math.atan2(Math.sqrt(r * r - (d / 2) ** 2), d / 2);
      const innerTip = Math.atan2(Math.sqrt(r * r - (d / 2) ** 2), -d / 2);
      ctx.fillStyle = "#F4D35E";
      ctx.beginPath();
      ctx.arc(0, 0, r, tip, -tip + Math.PI * 2, false);
      ctx.arc(d, 0, r, -innerTip, innerTip, true);
      ctx.closePath();
      ctx.fill();
      break;
    }
  }
}
