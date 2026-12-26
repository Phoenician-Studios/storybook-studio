// The size a page picture is made at (SS-237): the shape of the picture box
// on its page, with enough pixels to print without the preflight stopping the
// book (150 DPI, SS-95). GPT Image 2.6 takes any WIDTHxHEIGHT in steps of 16,
// up to 3840 a side, between 1:3 and 3:1, from 655,360 to 8,294,400 pixels
// (the official `openai` package, 7.82.1, checked 2026-12-26).

/** A little over the 150 DPI that blocks printing, so rounding never lands under it. Higher would make bigger, slower pictures. */
const dotsPerInch = 160;
const step = 16;
const maxSide = 3840;
const minPixels = 1_048_576;
const maxPixels = 8_294_400;

/** "WIDTHxHEIGHT" for a picture box of this size in inches. */
export function pagePictureSize(box: { readonly width: number; readonly height: number }): string {
  if (!(box.width > 0 && box.height > 0)) throw new RangeError("The picture box has no size");
  const scale = Math.max(dotsPerInch, Math.sqrt(minPixels / (box.width * box.height)));
  const side = (inches: number) => Math.min(maxSide, Math.ceil((inches * scale) / step) * step);
  const size = `${side(box.width)}x${side(box.height)}`;
  if (!isPagePictureSize(size)) throw new RangeError("The picture box can't be painted");
  return size;
}

/** True only for a size the model takes. */
export function isPagePictureSize(size: string): boolean {
  const match = /^(\d{3,4})x(\d{3,4})$/.exec(size);
  if (match === null) return false;
  const [width, height] = [Number(match[1]), Number(match[2])];
  const pixels = width * height;
  return width % step === 0 && height % step === 0 && width <= maxSide && height <= maxSide && pixels >= minPixels && pixels <= maxPixels && width <= 3 * height && height <= 3 * width;
}
