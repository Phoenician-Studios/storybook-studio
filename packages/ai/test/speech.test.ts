import { createFamilyKeyer, createFlagEvaluator, createInMemoryFlagProvider, type FlagEvaluator } from "@storybook-studio/flags";
import { describe, expect, it } from "vitest";
import {
  azureSpeechPath,
  azureSpeechQuery,
  buildGatewayRequest,
  checkDictationAudio,
  createGatewaySpeechTranscriber,
  createSpeechToText,
  isProviderEnabled,
  isRealTimeSpeechPath,
  isRealTimeSpeechQuery,
  maxDictationBytes,
  serverSpeechToText,
  unavailableSpeechToText,
  vendorTerms,
  voiceToTextFlag,
  type AiProviderId,
  type SpeechTranscriber,
  type VendorTerms,
} from "../src";
import { recordingFetch, recordingLogger, syntheticConfig } from "./helpers";

// Voice typing (SS-72), with test doubles only: no Azure, no gateway, no real
// flag provider. The "audio" is a synthetic sine tone built here, never a
// recording of anyone's voice; the "transcripts" are made-up sentences.

const quiet = { log: () => {} };
const secret = "synthetic-test-secret-that-is-long-enough-0123456789";
const familyId = "fam_test_1";

/** A synthetic 16-bit PCM WAV: a tone, never a voice. */
function toneWav(seconds: number, { rate = 16_000, channels = 1, bits = 16 }: { rate?: number; channels?: number; bits?: number } = {}): Uint8Array<ArrayBuffer> {
  const samples = Math.floor(seconds * rate);
  const dataBytes = samples * channels * (bits / 8);
  const bytes = new Uint8Array(44 + dataBytes);
  const view = new DataView(bytes.buffer);
  const put = (at: number, text: string) => [...text].forEach((ch, i) => view.setUint8(at + i, ch.charCodeAt(0)));
  put(0, "RIFF");
  view.setUint32(4, 36 + dataBytes, true);
  put(8, "WAVE");
  put(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, channels, true);
  view.setUint32(24, rate, true);
  view.setUint32(28, rate * channels * (bits / 8), true);
  view.setUint16(32, channels * (bits / 8), true);
  view.setUint16(34, bits, true);
  put(36, "data");
  view.setUint32(40, dataBytes, true);
  if (bits === 16) for (let i = 0; i < samples * channels; i++) view.setInt16(44 + i * 2, Math.round(Math.sin(i / 8) * 1000), true);
  return bytes;
}

const signedSpeechRegistry: Readonly<Record<AiProviderId, VendorTerms>> = {
  ...vendorTerms,
  "azure-speech": { ...vendorTerms["azure-speech"], noTraining: true, minimalRetention: true, minorsPermitted: true, signedOn: "2026-12-01" },
};
const speechConfig = { ...syntheticConfig, enabledProviders: new Set(["azure-speech"]) };
const answer = (body: unknown, status = 200) => () => Response.json(body, { status });

async function flagsWith(on: readonly string[]): Promise<FlagEvaluator> {
  const rules = Object.fromEntries(on.map((f) => [f, true]));
  return createFlagEvaluator({ provider: createInMemoryFlagProvider(rules), familyKeyer: await createFamilyKeyer(secret), environment: "staging", logger: quiet });
}

function fakeTranscriber(result: Awaited<ReturnType<SpeechTranscriber["transcribe"]>> | Error): SpeechTranscriber & { calls: number } {
  const t = {
    provider: "azure-speech" as const,
    model: "synthetic-speech-model",
    calls: 0,
    transcribe: async () => {
      t.calls += 1;
      if (result instanceof Error) throw result;
      return result;
    },
  };
  return t;
}

describe("the Azure AI Speech vendor entry", () => {
  it("is recorded unsigned, so it is enabled nowhere even when allowlisted", () => {
    expect(vendorTerms["azure-speech"]).toMatchObject({ noTraining: false, minimalRetention: false, minorsPermitted: false, signedOn: null });
    expect(isProviderEnabled("azure-speech", new Set(["azure-speech"]))).toBe(false);
  });

  it("is reached through an AI Gateway custom provider, never a vendor host in the repo", () => {
    expect(vendorTerms["azure-speech"].gatewaySegment).toBe("custom-azure-speech");
    expect(vendorTerms["azure-speech"].requestHeaders).toEqual({});
  });
});

describe("real-time only (never batch transcription, which stores data)", () => {
  it("accepts only the real-time short-audio path and our fixed query", () => {
    expect(isRealTimeSpeechPath(azureSpeechPath)).toBe(true);
    expect(isRealTimeSpeechQuery(azureSpeechQuery)).toBe(true);
    expect(azureSpeechQuery).toEqual({ language: "en-US", format: "simple", profanity: "masked" });
  });

  it("refuses the batch, Custom Speech and logging APIs", () => {
    for (const path of [
      "speechtotext/v3.2/transcriptions",
      "speechtotext/transcriptions:submit",
      "speechtotext/v3.1/datasets",
      "speechtotext/v3.1/models",
      "speechtotext/v3.1/endpoints",
      "speech/recognition/conversation/cognitiveservices/v1/batch",
      "speech/recognition/dictation/cognitiveservices/v1",
    ]) {
      expect(isRealTimeSpeechPath(path), path).toBe(false);
    }
    expect(isRealTimeSpeechQuery({ ...azureSpeechQuery, storeAudio: "true" })).toBe(false);
    expect(isRealTimeSpeechQuery({ language: "en-US", format: "simple" })).toBe(false);
    expect(isRealTimeSpeechQuery({ ...azureSpeechQuery, profanity: "raw" })).toBe(false);
  });

  it("builds no transcriber for any other path or query, even with a signed vendor", () => {
    const base = { config: speechConfig, registry: signedSpeechRegistry };
    expect(createGatewaySpeechTranscriber({ ...base, path: "speechtotext/v3.2/transcriptions" })).toBeNull();
    expect(createGatewaySpeechTranscriber({ ...base, query: { ...azureSpeechQuery, storeAudio: "true" } })).toBeNull();
    expect(createGatewaySpeechTranscriber(base)).not.toBeNull();
  });
});

describe("checkDictationAudio", () => {
  it("accepts 16 kHz mono 16-bit PCM WAV from a quarter second to 60 seconds", () => {
    expect(checkDictationAudio(toneWav(2))).toEqual({ ok: true });
    expect(checkDictationAudio(toneWav(59.9))).toEqual({ ok: true });
  });

  it("refuses anything else", () => {
    expect(checkDictationAudio(toneWav(0.1))).toEqual({ ok: false, problem: "too_short" });
    expect(checkDictationAudio(new Uint8Array(maxDictationBytes + 1))).toEqual({ ok: false, problem: "too_large" });
    expect(checkDictationAudio(toneWav(1, { rate: 44_100 }))).toEqual({ ok: false, problem: "wrong_format" });
    expect(checkDictationAudio(toneWav(1, { channels: 2 }))).toEqual({ ok: false, problem: "wrong_format" });
    expect(checkDictationAudio(toneWav(1, { bits: 8 }))).toEqual({ ok: false, problem: "wrong_format" });
    expect(checkDictationAudio(new TextEncoder().encode("not a wav file at all, synthetic"))).toEqual({ ok: false, problem: "not_wav" });
    const truncated = toneWav(1).slice(0, 2000);
    expect(checkDictationAudio(truncated)).toEqual({ ok: false, problem: "not_wav" });
  });
});

describe("createGatewaySpeechTranscriber", () => {
  it("is null without a gateway, without the allowlist, or without signed terms (today)", () => {
    expect(createGatewaySpeechTranscriber({ config: null, registry: signedSpeechRegistry })).toBeNull();
    expect(createGatewaySpeechTranscriber({ config: syntheticConfig, registry: signedSpeechRegistry })).toBeNull();
    expect(createGatewaySpeechTranscriber({ config: speechConfig })).toBeNull();
    expect(createGatewaySpeechTranscriber({ config: speechConfig, registry: signedSpeechRegistry, provider: "azure-content-safety" })).toBeNull();
  });

  it("sends the clip only, to the real-time path through the gateway, with payload logging off and no IDs", async () => {
    const recorder = recordingFetch(answer({ RecognitionStatus: "Success", DisplayText: "The synthetic dragon flew home.", Offset: 0, Duration: 1 }));
    const transcriber = createGatewaySpeechTranscriber({ config: speechConfig, registry: signedSpeechRegistry, fetch: recorder.fetch })!;
    const wav = toneWav(1);
    await expect(transcriber.transcribe(wav)).resolves.toEqual({ kind: "text", text: "The synthetic dragon flew home." });
    const [call] = recorder.calls;
    expect(call?.url).toBe(buildGatewayRequest(speechConfig, "azure-speech", azureSpeechPath, "voice_to_text", azureSpeechQuery).url);
    expect(call?.url).toContain("/custom-azure-speech/speech/recognition/conversation/cognitiveservices/v1?");
    expect(call?.url).not.toMatch(/transcriptions|speechtotext/);
    const headers = call?.init.headers as Record<string, string>;
    expect(headers["content-type"]).toBe("audio/wav; codecs=audio/pcm; samplerate=16000");
    expect(headers["cf-aig-collect-log-payload"]).toBe("false");
    expect(headers["cf-aig-skip-cache"]).toBe("true");
    expect(headers["cf-aig-metadata"]).toBe(JSON.stringify({ feature: "voice_to_text" }));
    expect(call?.init.body).toBe(wav);
    expect(JSON.stringify(headers)).not.toContain(familyId);
  });

  it("reads silence and babble as no speech, and throws on errors and unreadable answers", async () => {
    for (const status of ["NoMatch", "InitialSilenceTimeout", "BabbleTimeout"]) {
      const t = createGatewaySpeechTranscriber({ config: speechConfig, registry: signedSpeechRegistry, fetch: recordingFetch(answer({ RecognitionStatus: status })).fetch })!;
      await expect(t.transcribe(toneWav(1))).resolves.toEqual({ kind: "no_speech" });
    }
    const errorStatus = createGatewaySpeechTranscriber({ config: speechConfig, registry: signedSpeechRegistry, fetch: recordingFetch(answer({ RecognitionStatus: "Error" })).fetch })!;
    await expect(errorStatus.transcribe(toneWav(1))).rejects.toMatchObject({ name: "SpeechTranscriberError" });
    const http = createGatewaySpeechTranscriber({ config: speechConfig, registry: signedSpeechRegistry, fetch: recordingFetch(answer({}, 500)).fetch })!;
    await expect(http.transcribe(toneWav(1))).rejects.toMatchObject({ status: 500 });
    const garbage = createGatewaySpeechTranscriber({ config: speechConfig, registry: signedSpeechRegistry, fetch: recordingFetch(answer(["synthetic"])).fetch })!;
    await expect(garbage.transcribe(toneWav(1))).rejects.toMatchObject({ name: "SpeechTranscriberError" });
  });

  it("never logs the words", async () => {
    const { lines, logger } = recordingLogger();
    const t = createGatewaySpeechTranscriber({ config: speechConfig, registry: signedSpeechRegistry, logger, fetch: recordingFetch(answer({ RecognitionStatus: "Error", DisplayText: "Synthetic secret words" })).fetch })!;
    await expect(t.transcribe(toneWav(1))).rejects.toBeDefined();
    expect(JSON.stringify(lines)).not.toContain("Synthetic secret words");
  });
});

describe("createSpeechToText", () => {
  it("is off without a signed vendor, whatever the flag says", async () => {
    const stt = createSpeechToText({ transcriber: null, flags: await flagsWith([voiceToTextFlag]), logger: quiet });
    expect(await stt.enabledFor(familyId)).toBe(false);
    expect(await stt.transcribe(toneWav(1), familyId)).toEqual({ outcome: "unavailable", reason: "not_configured" });
    expect(await unavailableSpeechToText.enabledFor(familyId)).toBe(false);
  });

  it("is off while the flag is off or can't be read, and sends nothing", async () => {
    const t = fakeTranscriber({ kind: "text", text: "Synthetic words" });
    const off = createSpeechToText({ transcriber: t, flags: await flagsWith([]), logger: quiet });
    expect(await off.enabledFor(familyId)).toBe(false);
    expect(await off.transcribe(toneWav(1), familyId)).toEqual({ outcome: "unavailable", reason: "flag_off" });
    const none = createSpeechToText({ transcriber: t, flags: null, logger: quiet });
    expect(await none.transcribe(toneWav(1), familyId)).toEqual({ outcome: "unavailable", reason: "flag_off" });
    const broken = createSpeechToText({ transcriber: t, flags: { isEnabled: async () => { throw new Error("synthetic outage"); } } as unknown as FlagEvaluator, logger: quiet });
    expect(await broken.enabledFor(familyId)).toBe(false);
    expect(t.calls).toBe(0);
  });

  it("doesn't depend on the AI helpers kill switch: only its own flag", async () => {
    const t = fakeTranscriber({ kind: "text", text: "Synthetic words" });
    const stt = createSpeechToText({ transcriber: t, flags: await flagsWith([voiceToTextFlag]), logger: quiet });
    expect(await stt.enabledFor(familyId)).toBe(true);
  });

  it("rejects a clip in the wrong format before sending it", async () => {
    const t = fakeTranscriber({ kind: "text", text: "Synthetic words" });
    const stt = createSpeechToText({ transcriber: t, flags: await flagsWith([voiceToTextFlag]), logger: quiet });
    expect(await stt.transcribe(toneWav(1, { rate: 8000 }), familyId)).toEqual({ outcome: "rejected", reason: "wrong_format" });
    expect(t.calls).toBe(0);
  });

  it("returns the words with the provider and model, no speech, or unavailable when the vendor fails", async () => {
    const flags = await flagsWith([voiceToTextFlag]);
    const ok = createSpeechToText({ transcriber: fakeTranscriber({ kind: "text", text: "Synthetic words" }), flags, logger: quiet });
    expect(await ok.transcribe(toneWav(1), familyId)).toEqual({ outcome: "text", text: "Synthetic words", provider: "azure-speech", model: "synthetic-speech-model" });
    const silent = createSpeechToText({ transcriber: fakeTranscriber({ kind: "no_speech" }), flags, logger: quiet });
    expect(await silent.transcribe(toneWav(1), familyId)).toEqual({ outcome: "no_speech", provider: "azure-speech", model: "synthetic-speech-model" });
    const { lines, logger } = recordingLogger();
    const failing = createSpeechToText({ transcriber: fakeTranscriber(new Error("Synthetic secret words")), flags, logger });
    expect(await failing.transcribe(toneWav(1), familyId)).toEqual({ outcome: "unavailable", reason: "vendor_failed" });
    expect(JSON.stringify(lines)).not.toContain("Synthetic secret words");
    expect(JSON.stringify(lines)).not.toContain(familyId);
  });

  it("caps the words at the page's text limit", async () => {
    const stt = createSpeechToText({ transcriber: fakeTranscriber({ kind: "text", text: "a".repeat(5000) }), flags: await flagsWith([voiceToTextFlag]), logger: quiet });
    const result = await stt.transcribe(toneWav(1), familyId);
    expect(result.outcome === "text" && result.text.length).toBe(2000);
  });
});

describe("serverSpeechToText", () => {
  it("is the unavailable service in every environment today (unsigned vendor, empty allowlists)", async () => {
    const env = { APP_ENV: "staging", AI_GATEWAY_ID: "storybook-studio-staging", AI_GATEWAY_ACCOUNT_ID: "0".repeat(32), AI_GATEWAY_TOKEN: "synthetic-token-0123456789", AI_ENABLED_PROVIDERS: "azure-speech" };
    const stt = serverSpeechToText({ env, flags: await flagsWith([voiceToTextFlag]) });
    expect(stt).toBe(unavailableSpeechToText);
  });

  it("is wired once the vendor is signed and allowlisted (test registry only)", async () => {
    const env = { APP_ENV: "staging", AI_GATEWAY_ID: "storybook-studio-staging", AI_GATEWAY_ACCOUNT_ID: "0".repeat(32), AI_GATEWAY_TOKEN: "synthetic-token-0123456789", AI_ENABLED_PROVIDERS: "azure-speech" };
    const stt = serverSpeechToText({ env, flags: await flagsWith([voiceToTextFlag]), registry: signedSpeechRegistry, fetch: recordingFetch(answer({ RecognitionStatus: "Success", DisplayText: "Synthetic words" })).fetch, logger: quiet });
    expect(await stt.enabledFor(familyId)).toBe(true);
    expect(await stt.transcribe(toneWav(1), familyId)).toMatchObject({ outcome: "text", text: "Synthetic words" });
  });
});
