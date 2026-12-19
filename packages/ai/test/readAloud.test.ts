import { createFamilyKeyer, createFlagEvaluator, createInMemoryFlagProvider, type FlagEvaluator } from "@storybook-studio/flags";
import { describe, expect, it } from "vitest";
import { createAiClient } from "../src/client";
import { AiOutputBlockedError, AiProviderError, AiRefusedError } from "../src/errors";
import { aiFeatureSpecs, aiLevelAllows } from "../src/features";
import { buildGatewayRequest } from "../src/gateway";
import type { AiAccessCheck, AiModerator } from "../src/hooks";
import { unavailableImageModerator } from "../src/moderation/image/moderator";
import { createOutputModerator } from "../src/moderation/image/output";
import { createTextModerator } from "../src/moderation/textModerator";
import { isProviderEnabled, vendorTerms, type AiProviderId, type VendorTerms } from "../src/providers";
import {
  azureSynthesisModel,
  azureSynthesisPath,
  escapeForSsml,
  isRealTimeSynthesisPath,
  maxReadAloudAudioBytes,
  readAloudProvider,
  readAloudRequest,
  readAloudSsml,
  readAzureSpeechAudio,
  readPageAloud,
} from "../src/readAloud";
import { aiHelperOpen } from "../src/wiring";
import { baseDeps, memoryFlagRecorder, memoryRecorder, recordingFetch, recordingLogger, syntheticChildWords, syntheticConfig } from "./helpers";

// Read-back, "Hear my page" (SS-78): Azure AI Speech's real-time
// text-to-speech through the one AI client. Synthetic data only: made-up IDs
// and words, and the "audio" is a few bytes shaped like an MP3 frame, never a
// voice. No vendor is called: fetch is a recording fake.

const context = { familyId: "fam_test_1", childProfileId: "kid_test_1", bookId: "book_test_1", pageId: "page_test_1" };

/** A registry where Azure AI Speech text-to-speech's terms are (pretend) signed, for tests. */
const signedSpeech: Readonly<Record<AiProviderId, VendorTerms>> = {
  ...vendorTerms,
  "azure-speech-tts": { ...vendorTerms["azure-speech-tts"], noTraining: true, minimalRetention: true, minorsPermitted: true, signedOn: "2026-12-01" },
};
const speechConfig = { ...syntheticConfig, enabledProviders: new Set(["azure-speech-tts"]) };

/** Bytes that start like an MPEG audio frame. Not sound. */
const fakeMp3 = new Uint8Array([0xff, 0xfb, 0x90, 0x64, 0, 0, 0, 0]);
const mp3Response = (bytes: Uint8Array = fakeMp3, type = "audio/mpeg") => new Response(bytes, { headers: { "content-type": type } });

const realModerator: AiModerator = createOutputModerator({ text: createTextModerator(), image: unavailableImageModerator });

function speechClient(overrides: Parameters<typeof baseDeps>[0] = {}, response: () => Response = () => mp3Response()) {
  const net = recordingFetch(response);
  const useRecorder = memoryRecorder();
  const flagRecorder = memoryFlagRecorder();
  const client = createAiClient(baseDeps({ config: speechConfig, registry: signedSpeech, fetch: net.fetch, useRecorder, flagRecorder, moderator: realModerator, ...overrides }));
  return { client, net, useRecorder, flagRecorder };
}

describe("the vendor: Azure AI Speech text-to-speech stays off until its terms are signed", () => {
  it("is recorded unsigned, so the committed registry enables it nowhere", () => {
    expect(vendorTerms["azure-speech-tts"]).toMatchObject({ noTraining: false, minimalRetention: false, minorsPermitted: false, signedOn: null });
    expect(isProviderEnabled("azure-speech-tts", new Set(["azure-speech-tts"]))).toBe(false);
  });

  it("is its own AI Gateway custom provider, with the audio format and no credential in its headers", () => {
    expect(vendorTerms["azure-speech-tts"].gatewaySegment).toBe("custom-azure-speech-tts");
    expect(vendorTerms["azure-speech-tts"].requestHeaders).toEqual({ "x-microsoft-outputformat": "audio-24khz-48kbitrate-mono-mp3", "user-agent": "storybook-studio" });
  });

  it("signing voice typing does not switch read-back on, and the other way round", () => {
    const sttOnly = { ...vendorTerms, "azure-speech": { ...vendorTerms["azure-speech"], noTraining: true, minimalRetention: true, minorsPermitted: true, signedOn: "2026-12-01" } };
    expect(isProviderEnabled("azure-speech-tts", new Set(["azure-speech", "azure-speech-tts"]), sttOnly)).toBe(false);
    expect(isProviderEnabled("azure-speech", new Set(["azure-speech", "azure-speech-tts"]), signedSpeech)).toBe(false);
  });

  it("with the committed registry, a tap sends nothing anywhere", async () => {
    const { client, net } = speechClient({ registry: vendorTerms });
    await expect(readPageAloud(client, { context, childText: syntheticChildWords })).rejects.toMatchObject({ reason: "provider_not_enabled" });
    expect(net.calls).toHaveLength(0);
  });
});

describe("real-time synthesis only", () => {
  it("accepts only the real-time path", () => {
    expect(isRealTimeSynthesisPath(azureSynthesisPath)).toBe(true);
    for (const path of [
      "texttospeech/batchsyntheses/job-1",
      "texttospeech/3.1-preview1/batchsynthesis",
      "cognitiveservices/v1/batch",
      "api/texttospeech/v3.0/longaudiosynthesis",
      "cognitiveservices/voices/list",
      "customvoice/endpoints",
      "cognitiveservices/v2",
      "",
    ]) {
      expect(isRealTimeSynthesisPath(path)).toBe(false);
    }
  });

  it("the client refuses a read-back request on any other path, before anything is sent", async () => {
    const { client, net } = speechClient();
    const request = readAloudRequest({ ...context, feature: "read_aloud" }, syntheticChildWords);
    for (const path of ["texttospeech/batchsyntheses/job-1", "cognitiveservices/v1/batch", "v1/messages"]) {
      await expect(client.run({ ...request, path })).rejects.toMatchObject({ reason: "invalid_request" });
    }
    expect(net.calls).toHaveLength(0);
  });
});

describe("the request: our fixed SSML around the page's own words", () => {
  it("escapes every markup character, so the words can't be read as SSML, and drops control characters", () => {
    expect(escapeForSsml(`Pip said "Boo!" & ran <fast> > home's door\u0000\u0007`)).toBe("Pip said &quot;Boo!&quot; &amp; ran &lt;fast&gt; &gt; home&apos;s door");
    const ssml = readAloudSsml('</prosody></voice><voice name="other">Hi');
    expect(ssml.match(/<voice /g)).toHaveLength(1);
    expect(ssml).toContain("&lt;/prosody&gt;&lt;/voice&gt;&lt;voice name=&quot;other&quot;&gt;Hi");
    expect(ssml.startsWith('<speak version="1.0" xml:lang="en-US"><voice name="en-US-JennyNeural">')).toBe(true);
  });

  it("goes through the gateway to the text-to-speech custom provider as SSML, with payload logging off and the cache skipped", async () => {
    const { client, net } = speechClient();
    const result = await readPageAloud(client, { context, childText: syntheticChildWords });
    expect(result.kind).toBe("audio");
    const call = net.calls[0];
    expect(call?.url).toBe(buildGatewayRequest(speechConfig, "azure-speech-tts", azureSynthesisPath, "read_aloud").url);
    expect(call?.url).toContain("/custom-azure-speech-tts/cognitiveservices/v1");
    const headers = call?.init.headers as Record<string, string>;
    expect(headers["content-type"]).toBe("application/ssml+xml");
    expect(headers["x-microsoft-outputformat"]).toBe("audio-24khz-48kbitrate-mono-mp3");
    expect(headers["cf-aig-collect-log-payload"]).toBe("false");
    expect(headers["cf-aig-skip-cache"]).toBe("true");
    expect(headers["cf-aig-metadata"]).toBe(JSON.stringify({ feature: "read_aloud" }));
    expect(call?.init.body).toBe(readAloudSsml(syntheticChildWords));
    // No ID of any kind leaves the Worker.
    expect(`${call?.url}${JSON.stringify(headers)}${String(call?.init.body)}`).not.toMatch(/fam_test_1|kid_test_1|book_test_1|page_test_1/);
  });

  it("the client refuses SSML that isn't exactly ours for the child's words, and SSML on any other feature", async () => {
    const { client, net } = speechClient({ config: { ...speechConfig, enabledProviders: new Set(["azure-speech-tts", "anthropic"]) } });
    const request = readAloudRequest({ ...context, feature: "read_aloud" }, syntheticChildWords);
    const other = { contentType: "application/ssml+xml", text: readAloudSsml("Words the child never wrote.") } as const;
    await expect(client.run({ ...request, rawBody: other })).rejects.toMatchObject({ reason: "invalid_request" });
    await expect(client.run({ ...request, rawBody: undefined })).rejects.toMatchObject({ reason: "invalid_request" });
    await expect(client.run({ ...request, body: { extra: true } })).rejects.toMatchObject({ reason: "invalid_request" });
    await expect(client.run({ ...request, childInput: { kind: "drawing", assetId: "asset_test_1" } })).rejects.toMatchObject({ reason: "invalid_request" });
    await expect(client.run({ ...request, context: { ...request.context, feature: "story_coach" } })).rejects.toMatchObject({ reason: "invalid_request" });
    expect(net.calls).toHaveLength(0);
  });
});

describe("the answer", () => {
  it("is MP3 audio of a sensible size, or the call fails and nothing is played", async () => {
    await expect(readAzureSpeechAudio(mp3Response())).resolves.toMatchObject({ kind: "audio", contentType: "audio/mpeg" });
    await expect(readAzureSpeechAudio(mp3Response(new Uint8Array([0x49, 0x44, 0x33, 4, 0, 0])))).resolves.toMatchObject({ kind: "audio" });
    await expect(readAzureSpeechAudio(mp3Response(fakeMp3, "application/json"))).rejects.toThrow();
    await expect(readAzureSpeechAudio(mp3Response(new Uint8Array(0)))).rejects.toThrow();
    await expect(readAzureSpeechAudio(mp3Response(new TextEncoder().encode("<html>not audio</html>")))).rejects.toThrow();
    await expect(readAzureSpeechAudio(mp3Response(new Uint8Array(maxReadAloudAudioBytes + 1).fill(0xff)))).rejects.toThrow();
    const { client } = speechClient({}, () => mp3Response(fakeMp3, "text/plain"));
    await expect(readPageAloud(client, { context, childText: syntheticChildWords })).rejects.toBeInstanceOf(AiProviderError);
  });

  it("comes back labelled as a computer voice, with provenance, and is logged per book as read_aloud", async () => {
    const { client, useRecorder } = speechClient();
    const result = await readPageAloud(client, { context, childText: `  ${syntheticChildWords}  ` });
    expect(result).toMatchObject({
      kind: "audio",
      contentType: "audio/mpeg",
      label: { text: "Computer voice", kidText: "A computer is reading this." },
      provenance: { feature: "read_aloud", provider: readAloudProvider, model: azureSynthesisModel },
    });
    expect(useRecorder.entries).toMatchObject([{ feature: "read_aloud", pageId: "page_test_1", provider: "azure-speech-tts", model: azureSynthesisModel }]);
  });
});

describe("the AI level, flags and quota apply (it is an AI helper)", () => {
  it("needs Light or Full: Off allows nothing", () => {
    expect(aiFeatureSpecs.read_aloud).toMatchObject({ minimumLevel: "light", outputKind: "audio", rateLimitCost: 2 });
    expect(aiLevelAllows("off", "read_aloud")).toBe(false);
    expect(aiLevelAllows("light", "read_aloud")).toBe(true);
    expect(aiLevelAllows("full", "read_aloud")).toBe(true);
  });

  it("a refused access check, AI level Off or a spent quota sends nothing", async () => {
    const denied: AiAccessCheck = { authorize: async () => ({ allowed: false }) };
    const off: AiAccessCheck = { authorize: async () => ({ allowed: true, aiLevel: "off" }) };
    for (const [overrides, reason] of [
      [{ accessCheck: denied }, "access_denied"],
      [{ accessCheck: off }, "ai_level_too_low"],
      [{ rateLimiter: { consume: async () => false } }, "rate_limited"],
      [{ rateLimiter: null }, "not_configured"],
      [{ config: null }, "not_configured"],
    ] as const) {
      const { client, net, useRecorder } = speechClient(overrides);
      await expect(readPageAloud(client, { context, childText: syntheticChildWords })).rejects.toBeInstanceOf(AiRefusedError);
      await expect(readPageAloud(client, { context, childText: syntheticChildWords })).rejects.toMatchObject({ reason });
      expect(net.calls).toHaveLength(0);
      expect(useRecorder.entries).toHaveLength(0);
    }
  });

  it("uses two units of the quota per read", async () => {
    const units: number[] = [];
    const { client } = speechClient({ rateLimiter: { consume: async (_call, n) => (units.push(n), true) } });
    await readPageAloud(client, { context, childText: syntheticChildWords });
    expect(units).toEqual([2]);
  });
});

describe("moderation: the audio says the words, so the words are what is checked", () => {
  it("a page with no words makes no call", async () => {
    const { client, net } = speechClient();
    expect(await readPageAloud(client, { context, childText: "   " })).toEqual({ kind: "needs_words" });
    expect(net.calls).toHaveLength(0);
  });

  it("stands down, with no call, when the words hold personal details or a word-list word", async () => {
    const log = recordingLogger();
    const { client, net, useRecorder } = speechClient();
    for (const words of ["Call me on 555-010-4477 after school.", "My email is pip@example.com.", "The damn dragon ran."]) {
      expect(await readPageAloud(client, { context, childText: words }, { logger: log.logger })).toEqual({ kind: "stood_down" });
    }
    expect(net.calls).toHaveLength(0);
    expect(useRecorder.entries).toHaveLength(0);
    expect(JSON.stringify(log.lines)).not.toMatch(/555|example|dragon/);
  });

  it("the output moderator blocks audio whose words don't pass, without filing a flag, and any audio that isn't read-back", async () => {
    const ctx = { ...context, feature: "read_aloud" as const };
    const audio = { kind: "audio", bytes: fakeMp3, contentType: "audio/mpeg" } as const;
    await expect(realModerator.moderate(audio, ctx, { kind: "text", text: syntheticChildWords })).resolves.toEqual({ decision: "allow" });
    await expect(realModerator.moderate(audio, ctx, { kind: "text", text: "My email is pip@example.com." })).resolves.toEqual({ decision: "block", category: "spoken_words_not_cleared" });
    await expect(realModerator.moderate(audio, ctx)).resolves.toEqual({ decision: "block", category: "no_moderator_for_output_kind" });
    await expect(realModerator.moderate(audio, ctx, { kind: "drawing", assetId: "asset_test_1" })).resolves.toMatchObject({ decision: "block" });
    await expect(realModerator.moderate(audio, { ...ctx, feature: "story_coach" }, { kind: "text", text: syntheticChildWords })).resolves.toMatchObject({ decision: "block" });
  });

  it("the client withholds audio the moderator blocks: nothing is logged as released, no flag is filed", async () => {
    const blocking: AiModerator = { moderate: async () => ({ decision: "block", category: "spoken_words_not_cleared" }) };
    const { client, useRecorder, flagRecorder } = speechClient({ moderator: blocking });
    await expect(readPageAloud(client, { context, childText: syntheticChildWords })).rejects.toBeInstanceOf(AiOutputBlockedError);
    expect(useRecorder.entries).toHaveLength(0);
    expect(flagRecorder.entries).toHaveLength(0);
  });

  it("a flag verdict on audio is withheld too: audio has no fallback", async () => {
    const flagging: AiModerator = { moderate: async () => ({ decision: "flag", category: "profanity", severity: "low", source: "local" }) };
    const { client } = speechClient({ moderator: flagging });
    await expect(readPageAloud(client, { context, childText: syntheticChildWords })).rejects.toBeInstanceOf(AiOutputBlockedError);
  });

  it("never logs the words or the audio", async () => {
    const log = recordingLogger();
    const { client } = speechClient({ logger: log.logger });
    await readPageAloud(client, { context, childText: syntheticChildWords }, { logger: log.logger });
    expect(JSON.stringify(log.lines)).not.toContain("dragon");
  });
});

describe("aiHelperOpen: whether the editor shows the helper at all", () => {
  const env = { APP_ENV: "staging", AI_GATEWAY_ID: "storybook-studio-staging", AI_GATEWAY_ACCOUNT_ID: "0".repeat(32), AI_GATEWAY_TOKEN: "synthetic-token-0123456789", AI_ENABLED_PROVIDERS: "azure-speech-tts" };
  const quiet = { log: () => undefined };
  const flagsWith = async (on: readonly string[]): Promise<FlagEvaluator> =>
    createFlagEvaluator({
      provider: createInMemoryFlagProvider(Object.fromEntries(on.map((key) => [key, true]))),
      familyKeyer: await createFamilyKeyer("synthetic-flag-secret-0123456789abcdef"),
      environment: "staging",
      logger: quiet,
    });
  const ask = async (overrides: Partial<Parameters<typeof aiHelperOpen>[0]> = {}) =>
    aiHelperOpen({ env, flags: await flagsWith(["ai-helpers", "ai-read-aloud"]), feature: "read_aloud", provider: "azure-speech-tts", familyId: "fam_test_1", registry: signedSpeech, ...overrides });

  it("is on only with the gateway, a signed and allowlisted vendor, the kill switch and the helper's flag", async () => {
    expect(await ask()).toBe(true);
    expect(await ask({ registry: vendorTerms })).toBe(false);
    expect(await ask({ registry: undefined })).toBe(false);
    expect(await ask({ env: { ...env, AI_ENABLED_PROVIDERS: "" } })).toBe(false);
    expect(await ask({ env: {} })).toBe(false);
    expect(await ask({ flags: null })).toBe(false);
    expect(await ask({ flags: await flagsWith(["ai-read-aloud"]) })).toBe(false);
    expect(await ask({ flags: await flagsWith(["ai-helpers"]) })).toBe(false);
    expect(await ask({ flags: { isEnabled: async () => Promise.reject(new Error("flags down")) } as unknown as FlagEvaluator })).toBe(false);
  });
});
