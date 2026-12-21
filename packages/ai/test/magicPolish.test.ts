import { describe, expect, it } from "vitest";
import { createAiClient, type AiRunRequest } from "../src/client";
import type { AiGatewayConfig } from "../src/config";
import { buildGatewayRequest } from "../src/gateway";
import type { AiModerator } from "../src/hooks";
import {
  defaultMagicPolishStyle,
  isMagicPolishStyle,
  magicPolishAdapterFor,
  magicPolishPrompt,
  magicPolishPrompts,
  magicPolishStyles,
  openAiMagicPolish,
  openAiMagicPolishModel,
  polishDrawing,
  sniffImageType,
  type MagicPolishDrawing,
} from "../src/magicPolish";
import { createOutputModerator } from "../src/moderation/image/output";
import { createTextModerator } from "../src/moderation/textModerator";
import { maxModeratedImageBytes } from "../src/moderation/image/categories";
import type { ImageClassifier } from "../src/moderation/image/classifier";
import { createImageModerator, type ImageModerator } from "../src/moderation/image/moderator";
import { vendorTerms } from "../src/providers";
import { allowFull, allowLight, baseDeps, memoryFlagRecorder, memoryRecorder, recordingFetch, syntheticConfig } from "./helpers";

// Magic Polish (SS-83): the OpenAI image edit adapter, the client's checks on
// its multipart form, and `polishDrawing`. Every gateway call is a fake
// `fetch` and every image is a few synthetic bytes: no real call, no real
// drawing, no real child.

/** Staging in demo mode with OpenAI listed (SS-199): the committed registry, OpenAI unsigned. */
const demoConfig: AiGatewayConfig = { ...syntheticConfig, enabledProviders: new Set<string>(), demoProviders: new Set(["openai"]) };
const productionConfig: AiGatewayConfig = { ...syntheticConfig, appEnv: "production", gatewayId: "storybook-studio-production", enabledProviders: new Set<string>(), demoProviders: new Set(["openai"]) };

const pngHeader = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const syntheticDrawingBytes = new Uint8Array([...pngHeader, 1, 2, 3, 4]);
/** The model answers with JPEG (SS-202). */
const syntheticPolishedBytes = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 7, 7, 7, 7, 7]);
const drawing: MagicPolishDrawing = { assetId: "asset_drawing_1", bytes: syntheticDrawingBytes, contentType: "image/png" };
const context = { feature: "magic_polish", familyId: "fam_test_1", childProfileId: "kid_test_1", bookId: "book_test_1", pageId: "page_test_1" } as const;

const b64 = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes));
const editResponse = (bytes: Uint8Array = syntheticPolishedBytes) => () => Response.json({ created: 1, data: [{ b64_json: b64(bytes) }], output_format: "jpeg" });

function magicRequest(overrides: Partial<AiRunRequest> = {}): AiRunRequest {
  return {
    context,
    childInput: { kind: "drawing", assetId: drawing.assetId },
    provider: "openai",
    model: openAiMagicPolishModel,
    path: openAiMagicPolish.path,
    body: {},
    form: openAiMagicPolish.buildForm(drawing, "close"),
    readOutput: openAiMagicPolish.readOutput,
    ...overrides,
  };
}

/** The real output moderator with an image moderator double that answers `answer`. */
function imageModeratorSaying(answer: Awaited<ReturnType<ImageModerator["check"]>>): AiModerator {
  const image: ImageModerator = { enabledFor: async () => true, check: async () => answer };
  return createOutputModerator({ text: createTextModerator({ classifier: null }), image });
}

function demoClient(fetchImpl: typeof fetch, overrides: Parameters<typeof baseDeps>[0] = {}) {
  return createAiClient(baseDeps({ config: demoConfig, registry: vendorTerms, accessCheck: allowFull, moderator: imageModeratorSaying({ outcome: "passed" }), fetch: fetchImpl, ...overrides }));
}

describe("styles and prompts (the SS-85 hook)", () => {
  it("starts at the 'My drawing' end, and every style keeps the child's drawing", () => {
    expect(defaultMagicPolishStyle).toBe("close");
    expect(magicPolishStyles).toEqual(["close", "balanced", "storybook"]);
    for (const style of magicPolishStyles) {
      const prompt = magicPolishPrompt(style);
      expect(prompt).toContain("Keep exactly the same characters, shapes, poses, layout and colours.");
      expect(prompt).toContain("Do not add any new characters");
      expect(prompt.length).toBeLessThan(32_000);
    }
    expect(new Set(magicPolishStyles.map(magicPolishPrompt)).size).toBe(3);
    expect(isMagicPolishStyle("storybook")).toBe(true);
    expect(isMagicPolishStyle("a dragon on fire")).toBe(false);
  });
});

describe("the OpenAI adapter", () => {
  it("builds one image edit from the drawing and fixed fields only: no user or safety identifier, no input_fidelity", () => {
    const form = openAiMagicPolish.buildForm(drawing, "balanced");
    expect(form.fields).toEqual({ model: "gpt-image-2.6-flare", prompt: magicPolishPrompt("balanced"), n: "1", size: "auto", quality: "medium", output_format: "jpeg", output_compression: "90", moderation: "auto" });
    expect(form.image).toEqual({ bytes: syntheticDrawingBytes, contentType: "image/png" });
    expect(openAiMagicPolish.path).toBe("v1/images/edits");
    expect(magicPolishAdapterFor("openai")).toBe(openAiMagicPolish);
    expect(magicPolishAdapterFor("toString")).toBeNull();
    expect(magicPolishAdapterFor("anthropic")).toBeNull();
  });

  it("recognises only its own forms", () => {
    const form = openAiMagicPolish.buildForm(drawing, "close");
    expect(openAiMagicPolish.isOwnForm(form, openAiMagicPolishModel)).toBe(true);
    expect(openAiMagicPolish.isOwnForm({ ...form, fields: { ...form.fields, prompt: "Draw a castle" } }, openAiMagicPolishModel)).toBe(false);
    expect(openAiMagicPolish.isOwnForm({ ...form, fields: { ...form.fields, n: "4" } }, openAiMagicPolishModel)).toBe(false);
    expect(openAiMagicPolish.isOwnForm({ ...form, fields: { ...form.fields, user: "kid_test_1" } }, openAiMagicPolishModel)).toBe(false);
    expect(openAiMagicPolish.isOwnForm({ ...form, fields: { ...form.fields, moderation: "low" } }, openAiMagicPolishModel)).toBe(false);
    expect(openAiMagicPolish.isOwnForm(form, "gpt-image-1")).toBe(false);
    // JPEG at our quality only (SS-202): a PNG could go over the 4 MB moderation takes.
    expect(openAiMagicPolish.isOwnForm({ ...form, fields: { ...form.fields, output_format: "png" } }, openAiMagicPolishModel)).toBe(false);
    expect(openAiMagicPolish.isOwnForm({ ...form, fields: { ...form.fields, output_compression: "100" } }, openAiMagicPolishModel)).toBe(false);
    const withoutCompression = Object.fromEntries(Object.entries(form.fields).filter(([name]) => name !== "output_compression"));
    expect(openAiMagicPolish.isOwnForm({ ...form, fields: withoutCompression }, openAiMagicPolishModel)).toBe(false);
  });

  it("reads exactly one base64 image whose bytes are the type they say, and nothing else", async () => {
    await expect(openAiMagicPolish.readOutput(editResponse()())).resolves.toEqual({ kind: "image", bytes: syntheticPolishedBytes, contentType: "image/jpeg" });
    await expect(openAiMagicPolish.readOutput(Response.json({ data: [] }))).rejects.toThrow();
    await expect(openAiMagicPolish.readOutput(Response.json({ data: [{ b64_json: b64(syntheticPolishedBytes) }, { b64_json: b64(syntheticPolishedBytes) }] }))).rejects.toThrow();
    await expect(openAiMagicPolish.readOutput(Response.json({ data: [{ url: "https://example.test/x.png" }] }))).rejects.toThrow();
    await expect(openAiMagicPolish.readOutput(Response.json({ data: [{ b64_json: b64(new Uint8Array([1, 2, 3])) }] }))).rejects.toThrow();
    await expect(openAiMagicPolish.readOutput(Response.json({ data: [{ b64_json: "%%%" }] }))).rejects.toThrow();
  });

  it("sniffs PNG, JPEG and WebP by their first bytes", () => {
    expect(sniffImageType(syntheticDrawingBytes)).toBe("image/png");
    expect(sniffImageType(new Uint8Array([0xff, 0xd8, 0xff, 0]))).toBe("image/jpeg");
    expect(sniffImageType(new Uint8Array([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50]))).toBe("image/webp");
    expect(sniffImageType(new Uint8Array([0x3c, 0x73, 0x76, 0x67]))).toBeNull();
  });
});

describe("the client: one multipart call through the gateway (demo mode, fake transport)", () => {
  it("sends the drawing and the fixed fields as multipart, with the gateway headers and no content type of ours", async () => {
    const transport = recordingFetch(editResponse());
    const uses = memoryRecorder();
    const out = await demoClient(transport.fetch, { useRecorder: uses }).run(magicRequest());
    expect(out.outcome).toBe("released");
    if (out.outcome === "released") {
      expect(out.content).toEqual({ kind: "image", bytes: syntheticPolishedBytes, contentType: "image/jpeg" });
      expect(out.label.text).toBe("AI helper");
      expect(out.provenance).toMatchObject({ feature: "magic_polish", provider: "openai", model: "gpt-image-2.6-flare" });
    }
    expect(transport.calls).toHaveLength(1);
    const call = transport.calls[0]!;
    expect(call.url).toBe("https://gateway.ai.cloudflare.com/v1/0123456789abcdef0123456789abcdef/storybook-studio-staging/openai/v1/images/edits");
    const headers = call.init.headers as Record<string, string>;
    expect(headers["content-type"]).toBeUndefined();
    expect(headers["cf-aig-collect-log-payload"]).toBe("false");
    expect(headers["cf-aig-skip-cache"]).toBe("true");
    expect(headers["cf-aig-metadata"]).toBe(JSON.stringify({ feature: "magic_polish" }));
    expect(Object.keys(headers).some((h) => h.toLowerCase() === "authorization")).toBe(false);
    const body = call.init.body as FormData;
    expect(body).toBeInstanceOf(FormData);
    expect(body.get("prompt")).toBe(magicPolishPrompt("close"));
    expect(body.get("n")).toBe("1");
    expect(body.get("model")).toBe("gpt-image-2.6-flare");
    const file = body.get("image") as File;
    expect(file.type).toBe("image/png");
    expect(file.name).toBe("drawing.png");
    expect(new Uint8Array(await file.arrayBuffer())).toEqual(syntheticDrawingBytes);
    expect([...body.keys()].sort()).toEqual(["image", "model", "moderation", "n", "output_compression", "output_format", "prompt", "quality", "size"]);
    // Logged per book: feature, page, model, time.
    expect(uses.entries).toEqual([expect.objectContaining({ feature: "magic_polish", pageId: "page_test_1", provider: "openai", model: "gpt-image-2.6-flare" })]);
  });

  it.each([
    ["no form", { form: undefined }],
    ["a typed prompt", { form: { ...openAiMagicPolish.buildForm(drawing, "close"), fields: { ...openAiMagicPolish.buildForm(drawing, "close").fields, prompt: "Draw a castle" } } }],
    ["text input instead of the drawing", { childInput: { kind: "text", text: "a castle" } as const }],
    ["a JSON body as well", { body: { prompt: "a castle" } }],
    ["another path", { path: "v1/images/generations" }],
    ["another model", { model: "gpt-image-1" }],
    ["bytes that aren't the claimed image", { form: { ...openAiMagicPolish.buildForm(drawing, "close"), image: { bytes: new Uint8Array([1, 2, 3]), contentType: "image/png" as const } } }],
    ["a provider with no Magic Polish adapter", { provider: "anthropic" }],
  ])("refuses %s before anything leaves the Worker", async (_case, overrides) => {
    const transport = recordingFetch(editResponse());
    await expect(demoClient(transport.fetch).run(magicRequest(overrides as Partial<AiRunRequest>))).rejects.toMatchObject({ reason: "invalid_request" });
    expect(transport.calls).toHaveLength(0);
  });

  it("refuses a form on any other feature", async () => {
    const transport = recordingFetch(editResponse());
    const request = magicRequest({ context: { ...context, feature: "story_coach" }, childInput: { kind: "text", text: "The dragon." }, body: { x: 1 } });
    await expect(demoClient(transport.fetch).run(request)).rejects.toMatchObject({ reason: "invalid_request" });
    expect(transport.calls).toHaveLength(0);
  });

  it("refuses below AI level Full, on the server", async () => {
    const transport = recordingFetch(editResponse());
    await expect(demoClient(transport.fetch, { accessCheck: allowLight }).run(magicRequest())).rejects.toMatchObject({ reason: "ai_level_too_low" });
    expect(transport.calls).toHaveLength(0);
  });

  it("production never calls unsigned OpenAI, whatever its demo list says", async () => {
    const transport = recordingFetch(editResponse());
    const client = createAiClient(baseDeps({ config: productionConfig, registry: vendorTerms, accessCheck: allowFull, fetch: transport.fetch }));
    await expect(client.run(magicRequest())).rejects.toMatchObject({ reason: "provider_not_enabled" });
    expect(transport.calls).toHaveLength(0);
  });

  it("withholds the image when moderation flags it, records the flag, and never releases it", async () => {
    const flags = memoryFlagRecorder();
    const client = demoClient(recordingFetch(editResponse()).fetch, { moderator: imageModeratorSaying({ outcome: "flagged", category: "violence", severity: "medium" }), flagRecorder: flags });
    await expect(client.run(magicRequest())).rejects.toMatchObject({ name: "AiOutputBlockedError" });
    expect(flags.entries).toEqual([expect.objectContaining({ feature: "magic_polish", pageId: "page_test_1", category: "violence" })]);
  });

  it("withholds the image when moderation is unavailable (switched off, no vendor, a failed check)", async () => {
    const client = demoClient(recordingFetch(editResponse()).fetch, { moderator: imageModeratorSaying({ outcome: "unavailable", reason: "switched_off" }) });
    await expect(client.run(magicRequest())).rejects.toMatchObject({ name: "AiOutputBlockedError", category: "image_moderation_switched_off" });
  });

  it("treats an unreadable answer or a 5xx as a provider failure", async () => {
    await expect(demoClient(recordingFetch(() => Response.json({ data: [] })).fetch).run(magicRequest())).rejects.toMatchObject({ name: "AiProviderError" });
    await expect(demoClient(recordingFetch(() => new Response("busy", { status: 503 })).fetch).run(magicRequest())).rejects.toMatchObject({ name: "AiProviderError", status: 503 });
  });
});

describe("polishDrawing", () => {
  it("makes the asked-for number of versions, one call each, all moderated, logged and labelled", async () => {
    const transport = recordingFetch(editResponse());
    const uses = memoryRecorder();
    const result = await polishDrawing(demoClient(transport.fetch, { useRecorder: uses }), { context, drawing, style: "storybook", count: 3 });
    expect(result.versions).toHaveLength(3);
    expect(result).toMatchObject({ failed: 0, withheld: 0, refused: null });
    expect(transport.calls).toHaveLength(3);
    for (const call of transport.calls) expect((call.init.body as FormData).get("prompt")).toBe(magicPolishPrompt("storybook"));
    expect(uses.entries).toHaveLength(3);
    expect(result.outputs).toEqual(Array.from({ length: 3 }, () => ({ size: "up_to_1mb", outcome: "released" })));
    for (const v of result.versions) expect(v.label.kidText).toBe("A computer helped with this.");
  });

  it("counts provider failures (worth a retry) apart from withheld outputs (not)", async () => {
    let n = 0;
    const flaky = recordingFetch(() => (n++ === 0 ? new Response("busy", { status: 502 }) : editResponse()()));
    const result = await polishDrawing(demoClient(flaky.fetch), { context, drawing, style: "close", count: 2 });
    expect(result).toMatchObject({ failed: 1, withheld: 0, refused: null });
    expect(result.versions).toHaveLength(1);
    // Only an image the model returned has a size.
    expect(result.outputs).toEqual([{ size: "up_to_1mb", outcome: "released" }]);

    const blocked = await polishDrawing(demoClient(recordingFetch(editResponse()).fetch, { moderator: imageModeratorSaying({ outcome: "flagged", category: "sexual_content", severity: "high" }) }), { context, drawing, style: "close", count: 2 });
    expect(blocked).toMatchObject({ versions: [], failed: 0, withheld: 2, refused: null });
  });

  it("withholds an output over 4 MB without sending it to the vendor or trying again, and reports its size as a bucket (SS-202)", async () => {
    const big = new Uint8Array(maxModeratedImageBytes + 1);
    big.set(syntheticPolishedBytes);
    const checked: Uint8Array[] = [];
    const classifier: ImageClassifier = {
      classify: async (image) => {
        checked.push(image.bytes);
        return { flagged: false };
      },
    };
    const image = createImageModerator({ classifier, flags: { isEnabled: async () => true }, logger: { log: () => {} } });
    const moderator = createOutputModerator({ text: createTextModerator({ classifier: null }), image });
    let n = 0;
    const transport = recordingFetch(() => (n++ === 0 ? Response.json({ data: [{ b64_json: Buffer.from(big).toString("base64") }] }) : editResponse()()));
    const uses = memoryRecorder();
    const result = await polishDrawing(demoClient(transport.fetch, { moderator, useRecorder: uses }), { context, drawing, style: "close", count: 2 });

    expect(result).toMatchObject({ failed: 0, withheld: 1, refused: null });
    expect(result.versions.map((v) => v.image)).toEqual([{ bytes: syntheticPolishedBytes, contentType: "image/jpeg" }]);
    expect([...result.outputs].sort((a, b) => a.size.localeCompare(b.size))).toEqual([
      { size: "over_4mb", outcome: "withheld" },
      { size: "up_to_1mb", outcome: "released" },
    ]);
    // The vendor saw exactly the released bytes, and no shrunken copy of the big one.
    expect(checked).toEqual([syntheticPolishedBytes]);
    expect(transport.calls).toHaveLength(2);
    expect(uses.entries).toHaveLength(1);
  });

  it("reports a refusal (level, flags, quota, provider) and makes no call", async () => {
    const transport = recordingFetch(editResponse());
    const result = await polishDrawing(demoClient(transport.fetch, { rateLimiter: { consume: async () => false } }), { context, drawing, style: "close", count: 3 });
    expect(result).toMatchObject({ versions: [], refused: "rate_limited" });
    expect(transport.calls).toHaveLength(0);
  });

  it("is Magic Polish only, and makes 1 to 3 versions", async () => {
    const client = demoClient(recordingFetch(editResponse()).fetch);
    await expect(polishDrawing(client, { context: { ...context, feature: "story_coach" }, drawing, style: "close", count: 2 })).rejects.toThrow(TypeError);
    await expect(polishDrawing(client, { context, drawing, style: "close", count: 4 })).rejects.toThrow(RangeError);
    await expect(polishDrawing(client, { context, drawing, style: "close", count: 0 })).rejects.toThrow(RangeError);
  });
});

describe("the gateway's multipart content type", () => {
  it("is on the closed list, and leaves the header to fetch", () => {
    const request = buildGatewayRequest(demoConfig, "openai", "v1/images/edits", "magic_polish", {}, "multipart/form-data");
    expect(request.headers["content-type"]).toBeUndefined();
    expect(buildGatewayRequest(demoConfig, "openai", "v1/images/edits", "magic_polish").headers["content-type"]).toBe("application/json");
  });
});

describe("prompts", () => {
  it("every prompt the client accepts is one of ours", () => {
    expect([...magicPolishPrompts].every((p) => magicPolishStyles.some((s) => magicPolishPrompt(s) === p))).toBe(true);
  });
});
