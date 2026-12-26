// Magic Polish (SS-83). See docs/ai-gateway.md#magic-polish-ss-83.
export { defaultMagicPolishAdapter, magicPolishAdapterFor, magicPolishAdapters } from "./adapters";
export { isAcceptedImage, magicPolishImageTypes, magicPolishMaxImageBytes, sniffImageType, type MagicPolishImageType } from "./image";
export { MagicPolishOutputError, openAiMagicPolish, openAiMagicPolishModel, openAiMagicPolishPath } from "./openai";
export { polishDrawing, type PolishDrawingInput } from "./polish";
export type { ImageCallsResult, ImageOutputSize, MadeImage } from "./imageCalls";
export type { MagicPolishDrawing, MagicPolishForm, MagicPolishImageProvider } from "./provider";
export { defaultMagicPolishStyle, isMagicPolishStyle, magicPolishPrompt, magicPolishPrompts, magicPolishStyles, type MagicPolishStyle } from "./styles";
