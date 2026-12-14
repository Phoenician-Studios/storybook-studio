// Types for generate-print-fonts.mjs, used by test/print.test.ts (the drift check).
export interface GeneratedFontFace {
  readonly family: string;
  readonly weight: number;
  readonly unicodeRange: string;
  readonly woff2: string;
}
export declare const printFontSources: readonly { readonly family: string; readonly pkg: string; readonly weights: readonly number[] }[];
export declare function buildFontFaces(): GeneratedFontFace[];
export declare function renderModule(faces: readonly GeneratedFontFace[]): string;
