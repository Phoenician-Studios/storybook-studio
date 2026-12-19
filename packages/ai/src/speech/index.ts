// Voice typing (SS-72): real-time speech-to-text through AI Gateway. See docs/voice-typing.md.
export { checkDictationAudio, dictationSampleRate, maxDictationBytes, maxDictationSeconds, type DictationAudioCheck, type DictationAudioProblem } from "./audio";
export { azureSpeechModel, azureSpeechPath, azureSpeechQuery, isRealTimeSpeechPath, isRealTimeSpeechQuery, readAzureTranscript, type AzureTranscript } from "./azure";
export {
  createSpeechToText,
  maxTranscriptLength,
  unavailableSpeechToText,
  voiceToTextFlag,
  type SpeechToText,
  type SpeechToTextDeps,
  type SpeechToTextResult,
} from "./speechToText";
export { createGatewaySpeechTranscriber, defaultSpeechProvider, SpeechTranscriberError, type GatewaySpeechTranscriberDeps, type SpeechTranscriber } from "./transcriber";
