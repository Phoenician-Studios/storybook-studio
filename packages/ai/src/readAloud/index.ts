// Read-back, "Hear my page" (SS-78): real-time text-to-speech through the AI client. See docs/word-helper-read-back.md.
export {
  azureSynthesisModel,
  azureSynthesisPath,
  azureSynthesisVoice,
  escapeForSsml,
  isRealTimeSynthesisPath,
  maxReadAloudAudioBytes,
  maxReadAloudTextLength,
  readAloudAudioType,
  readAloudSsml,
  readAzureSpeechAudio,
} from "./azure";
export { readAloudProvider, readAloudRequest, readPageAloud, type ReadAloudDeps, type ReadAloudInput, type ReadAloudResult } from "./readAloud";
