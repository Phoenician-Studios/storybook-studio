// How far Magic Polish may move from the child's drawing (SS-83), and the
// fixed words each step sends. The style slider (SS-85) picks one of these;
// nothing else reaches the prompt. "close" is the "My drawing" end and the
// default. packages/db lists the same values (`magicPolishStyles` in its
// enums) for the request row; a test in workers/jobs checks they match.
//
// Product plan §3.3a: polished versions **in the style of the child's
// drawing**: same shapes, same colours, same character. Every step keeps
// that; only how finished the picture looks changes.

export const magicPolishStyles = ["close", "balanced", "storybook"] as const;
export type MagicPolishStyle = (typeof magicPolishStyles)[number];

/** The slider's starting point: the "My drawing" end. */
export const defaultMagicPolishStyle: MagicPolishStyle = "close";

export function isMagicPolishStyle(value: unknown): value is MagicPolishStyle {
  return typeof value === "string" && (magicPolishStyles as readonly string[]).includes(value);
}

/** What every request says, whatever the style. */
const keepTheDrawing = [
  "This is a drawing made by a child for their own picture book. Polish it, and keep it their drawing.",
  "Keep exactly the same characters, shapes, poses, layout and colours. Keep every thing the child drew where they drew it.",
  "Do not add any new characters, animals, objects, words, letters or numbers. Do not remove anything the child drew.",
  "Do not make anyone look like a real person or a photograph. Keep it a friendly, gentle children's illustration.",
].join(" ");

const styleWords: Readonly<Record<MagicPolishStyle, string>> = {
  close: "Change as little as possible: only tidy the lines and fill the colours more evenly, so it still looks hand drawn.",
  balanced: "Make it a little more finished: smoother lines, fuller colour and gentle shading, still clearly in the child's own style.",
  storybook: "Make it look like a finished picture-book illustration, with clean lines, rich colour and soft light, while staying the same drawing.",
};

/** The one prompt for `style`: our fixed words only, never anything a person typed. */
export function magicPolishPrompt(style: MagicPolishStyle): string {
  return `${keepTheDrawing} ${styleWords[style]}`;
}

/** Every prompt Magic Polish can send. The client refuses any other. */
export const magicPolishPrompts: ReadonlySet<string> = new Set(magicPolishStyles.map(magicPolishPrompt));
