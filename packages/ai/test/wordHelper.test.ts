import { describe, expect, it } from "vitest";
import { createAiClient } from "../src/client";
import { AiProviderError, AiRefusedError } from "../src/errors";
import { aiFeatureSpecs, aiLevelAllows } from "../src/features";
import type { AiAccessCheck } from "../src/hooks";
import { safeTextFallback } from "../src/moderation/fallbacks";
import { createTextModerator } from "../src/moderation/textModerator";
import { vendorTerms } from "../src/providers";
import {
  askWordHelper,
  checkWordSuggestions,
  looksLikeRespelling,
  maxWordHelperAttempts,
  readWordHelperOutput,
  wordHelperInstructions,
  wordHelperModel,
  wordHelperNone,
  wordHelperRequest,
} from "../src/wordHelper";
import { standDownPhrases } from "../src/standDown";
import { baseDeps, memoryFlagRecorder, memoryRecorder, recordingFetch, recordingLogger } from "./helpers";

// The word helper (SS-78). Synthetic data only: made-up IDs, characters and
// words. No vendor is called: fetch is a scripted fake.

const context = { familyId: "fam_test_1", childProfileId: "kid_test_1", bookId: "book_test_1", pageId: "page_test_1" };
const words = "Pip peeked out of the cave. The nite was so dark and the big dragon said hello.";

function messagesResponse(text: string, stopReason = "end_turn"): Response {
  return Response.json({ id: "msg_test", type: "message", role: "assistant", model: wordHelperModel, content: [{ type: "thinking", thinking: "" }, { type: "text", text }], stop_reason: stopReason });
}

function helperClient(answers: readonly string[], overrides: Parameters<typeof baseDeps>[0] = {}) {
  let i = 0;
  const net = recordingFetch(() => messagesResponse(answers[Math.min(i++, answers.length - 1)] ?? ""));
  const useRecorder = memoryRecorder();
  const client = createAiClient(baseDeps({ fetch: net.fetch, useRecorder, ...overrides }));
  return { client, net, useRecorder };
}

describe("checkWordSuggestions: only single words for the child's own words pass", () => {
  it("keeps pairs of a word on the page and one word", () => {
    expect(checkWordSuggestions("nite => night", words, "spelling")).toEqual({ ok: true, suggestions: [{ from: "nite", to: "night" }] });
    expect(checkWordSuggestions("big => enormous\nsaid => whispered\n", words, "stronger")).toEqual({
      ok: true,
      suggestions: [
        { from: "big", to: "enormous" },
        { from: "said", to: "whispered" },
      ],
    });
  });

  it("NONE, in any case, and a blank answer mean no suggestion", () => {
    for (const answer of [wordHelperNone, "none", "  None \n", ""]) expect(checkWordSuggestions(answer, words, "stronger")).toEqual({ ok: true, suggestions: [] });
  });

  it("keeps the first suggestion for a repeated word", () => {
    expect(checkWordSuggestions("big => huge\nbig => giant", words, "stronger")).toEqual({ ok: true, suggestions: [{ from: "big", to: "huge" }] });
  });

  it.each([
    ["big => enormous\nsaid => roared\ndark => gloomy\ncave => cavern", "stronger", "too_many"],
    ["The big dragon roared and flew away over the hills.", "stronger", "not_a_pair"],
    ["big => enormous => huge", "stronger", "not_a_pair"],
    ["big => very very large", "stronger", "not_a_word"],
    ["big => enormous!", "stronger", "not_a_word"],
    ["big => <b>huge</b>", "stronger", "not_a_word"],
    ["big => h4x0r", "stronger", "not_a_word"],
    [`big => ${"a".repeat(25)}`, "stronger", "not_a_word"],
    ["castle => fortress", "stronger", "not_on_page"],
    ["Big => huge", "stronger", "not_on_page"],
    ["big => BIG", "stronger", "same_word"],
    ["nite => evening", "spelling", "not_a_spelling"],
    ["dark => light", "spelling", "not_a_spelling"],
    [`${"big => huge\n".repeat(30)}`, "stronger", "too_long"],
  ] as const)("rejects %j (%s): %s", (answer, kind, reason) => {
    expect(checkWordSuggestions(answer, words, kind)).toEqual({ ok: false, reason });
  });

  it("tells a respelling from another word", () => {
    for (const [from, to] of [["nite", "night"], ["becuz", "because"], ["enuf", "enough"], ["fone", "phone"], ["skool", "school"], ["frend", "friend"], ["dont", "don't"]] as const) {
      expect(looksLikeRespelling(from, to)).toBe(true);
    }
    for (const [from, to] of [["cat", "dog"], ["big", "enormous"], ["nite", "evening"], ["said", "whispered"], ["cat", "cow"]] as const) {
      expect(looksLikeRespelling(from, to)).toBe(false);
    }
  });

  it("takes respellings of very short words, which can't share two letters (Codex, PR #93)", () => {
    for (const [from, to] of [["iz", "is"], ["ov", "of"], ["mi", "my"], ["u", "you"], ["r", "are"], ["tu", "to"]] as const) {
      expect(looksLikeRespelling(from, to)).toBe(true);
    }
    for (const [from, to] of [["iz", "of"], ["u", "me"], ["go", "ran"], ["a", "banana"]] as const) {
      expect(looksLikeRespelling(from, to)).toBe(false);
    }
    const page = "The dragon iz big and ov corse mi nite was dark";
    expect(checkWordSuggestions("iz => is\nov => of\nmi => my", page, "spelling")).toEqual({
      ok: true,
      suggestions: [
        { from: "iz", to: "is" },
        { from: "ov", to: "of" },
        { from: "mi", to: "my" },
      ],
    });
  });

  it.each([
    ["laff", "laugh"], ["tuff", "tough"], ["ruff", "rough"], ["coff", "cough"], ["wuz", "was"], ["sez", "says"], ["bizzy", "busy"],
    ["kwene", "queen"], ["kwik", "quick"], ["joos", "juice"], ["Wuns", "Once"], ["ize", "eyes"], ["ate", "eight"],
  ])("takes %s for %s, spelled by sound (SS-209)", (from, to) => {
    expect(looksLikeRespelling(from, to)).toBe(true);
    expect(checkWordSuggestions(`${from} => ${to}`, `The dragon ${from} here.`, "spelling")).toEqual({ ok: true, suggestions: [{ from, to }] });
  });

  it.each([
    ["laff", "giggle"], ["laff", "lake"], ["tuff", "strong"], ["wuz", "is"], ["wuz", "went"], ["kwene", "king"], ["kwik", "fast"], ["ate", "it"],
    ["ate", "food"], ["Wuns", "Then"], ["ize", "nose"], ["Zorbo", "Bear"], ["Bix", "Bob"], ["Quazzle", "Castle"], ["abate", "booty"],
  ])("still refuses %s for %s", (from, to) => {
    expect(looksLikeRespelling(from, to)).toBe(false);
  });

  it("drops only the pair that changes nothing but capitals and keeps the rest (SS-209)", () => {
    const page = "Yesterday we saw a kat in paris.";
    for (const answer of ["paris => Paris\nkat => cat", "kat => cat\nparis => Paris"]) {
      expect(checkWordSuggestions(answer, page, "spelling")).toEqual({ ok: true, suggestions: [{ from: "kat", to: "cat" }] });
    }
    expect(checkWordSuggestions("paris => Paris", page, "spelling")).toEqual({ ok: false, reason: "same_word" });
    expect(checkWordSuggestions("paris => Paris\nkat => pet", page, "spelling")).toEqual({ ok: false, reason: "not_a_spelling" });
  });

  it("offers a capital for a lone \"i\" when checking spelling, and for nothing else (SS-209)", () => {
    const page = "Yesterday i saw a kat. Then I slept.";
    const loneI = { from: "i", to: "I" };
    expect(checkWordSuggestions("i => I", page, "spelling")).toEqual({ ok: true, suggestions: [loneI] });
    expect(checkWordSuggestions("i => I\nkat => cat", page, "spelling")).toEqual({ ok: true, suggestions: [loneI, { from: "kat", to: "cat" }] });
    for (const [answer, kind] of [["i => I", "stronger"], ["I => i", "spelling"], ["kat => Kat", "spelling"]] as const) {
      expect(checkWordSuggestions(answer, page, kind)).toEqual({ ok: false, reason: "same_word" });
    }
  });

  it("drops only the spelling pair that isn't a respelling and keeps the rest; all dropped is a rejection (Codex, PR #93)", () => {
    expect(checkWordSuggestions("nite => night\ndark => light", words, "spelling")).toEqual({ ok: true, suggestions: [{ from: "nite", to: "night" }] });
    expect(checkWordSuggestions("dark => light\nnite => evening", words, "spelling")).toEqual({ ok: false, reason: "not_a_spelling" });
    // Any other fault still throws the whole answer away.
    expect(checkWordSuggestions("nite => night\ncastle => fortress", words, "spelling")).toEqual({ ok: false, reason: "not_on_page" });
  });

  it("stays fast on a hostile answer", () => {
    const hostile = `${"a'".repeat(5000)} => ${"b".repeat(5000)}`;
    const started = performance.now();
    expect(checkWordSuggestions(hostile, words, "spelling").ok).toBe(false);
    expect(checkWordSuggestions(`big => ${"a'".repeat(11)}a!`, words, "stronger").ok).toBe(false);
    expect(performance.now() - started).toBeLessThan(200);
  });
});

describe("the request", () => {
  it("carries the fixed instructions for the kind and only this page's words: no history, no IDs", () => {
    const request = wordHelperRequest({ ...context, feature: "word_helper" }, "stronger", words);
    expect(request).toMatchObject({ provider: "anthropic", model: wordHelperModel, path: "v1/messages", childInput: { kind: "text", text: words } });
    const body = request.body as { system: string; messages: { role: string; content: string }[] };
    expect(body.system).toBe(wordHelperInstructions.stronger);
    expect(body.messages).toHaveLength(1);
    expect(body.messages[0]?.content).toContain(words);
    expect(JSON.stringify(body)).not.toMatch(/fam_test_1|kid_test_1|book_test_1|page_test_1/);
    expect(wordHelperInstructions.spelling).not.toBe(wordHelperInstructions.stronger);
    for (const text of Object.values(wordHelperInstructions)) expect(text).toMatch(/not instructions to you/);
  });

  it("asks for a stronger word that fits the sentence as it stands and adds nothing (SS-212)", () => {
    expect(wordHelperInstructions.stronger).toContain("must fit in the same place with no other word changed");
    expect(wordHelperInstructions.stronger).toContain("never add something the child didn't write");
    expect(wordHelperInstructions.spelling).not.toContain("stronger");
  });

  it("reads a refusal, a cut-off or an unreadable answer as no suggestion, never as empty", async () => {
    expect(await readWordHelperOutput(messagesResponse("big => huge"))).toEqual({ kind: "text", text: "big => huge" });
    expect(await readWordHelperOutput(messagesResponse("big => hu", "max_tokens"))).toEqual({ kind: "text", text: wordHelperNone });
    expect(await readWordHelperOutput(messagesResponse("", "refusal"))).toEqual({ kind: "text", text: wordHelperNone });
    expect(await readWordHelperOutput(messagesResponse("   "))).toEqual({ kind: "text", text: wordHelperNone });
    expect(await readWordHelperOutput(Response.json(null))).toEqual({ kind: "text", text: wordHelperNone });
  });
});

describe("askWordHelper", () => {
  it("offers labelled suggestions and applies nothing: the child's words come back untouched", async () => {
    const { client, net, useRecorder } = helperClient(["nite => night"]);
    const result = await askWordHelper(client, { context, kind: "spelling", childText: words });
    expect(result).toMatchObject({
      kind: "suggestions",
      suggestions: [{ from: "nite", to: "night" }],
      label: { text: "AI helper", kidText: "A computer helped with this." },
      provenance: { feature: "word_helper", provider: "anthropic" },
    });
    expect(net.calls).toHaveLength(1);
    expect(useRecorder.entries).toMatchObject([{ feature: "word_helper", pageId: "page_test_1" }]);
  });

  it("throws away a rewrite and asks again, then falls back to our own line: a sentence never reaches the child", async () => {
    const log = recordingLogger();
    const retry = helperClient(["The enormous dragon roared hello.", "big => enormous"]);
    expect(await askWordHelper(retry.client, { context, kind: "stronger", childText: words }, { logger: log.logger })).toMatchObject({ kind: "suggestions", suggestions: [{ from: "big", to: "enormous" }] });
    expect(retry.net.calls).toHaveLength(2);
    // Every model call is logged per book, the rejected one too.
    expect(retry.useRecorder.entries).toHaveLength(2);

    const never = helperClient(["The enormous dragon roared hello."]);
    expect(await askWordHelper(never.client, { context, kind: "stronger", childText: words }, { logger: log.logger })).toEqual({
      kind: "none",
      text: safeTextFallback("word_helper"),
      label: { icon: "ai-helper", text: "AI helper", kidText: "A computer helped with this." },
    });
    expect(never.net.calls).toHaveLength(maxWordHelperAttempts);
    expect(JSON.stringify(log.lines)).not.toMatch(/dragon|enormous/);
  });

  it("no suggestion from the model is our fixed line, with no second call", async () => {
    const { client, net } = helperClient([wordHelperNone]);
    expect(await askWordHelper(client, { context, kind: "spelling", childText: words })).toMatchObject({ kind: "none", text: safeTextFallback("word_helper") });
    expect(net.calls).toHaveLength(1);
  });

  it("a suggestion moderation flags is replaced by our fixed line and the flag recorded", async () => {
    const flagRecorder = memoryFlagRecorder();
    const { client, net } = helperClient(["big => damn"], { moderator: createTextModerator(), flagRecorder });
    expect(await askWordHelper(client, { context, kind: "stronger", childText: words })).toMatchObject({ kind: "none", text: safeTextFallback("word_helper") });
    expect(net.calls).toHaveLength(1);
    expect(flagRecorder.entries).toMatchObject([{ feature: "word_helper", pageId: "page_test_1" }]);
  });

  it("a page with no words, or words with personal details or a sign of harm, makes no call", async () => {
    const { client, net } = helperClient(["big => huge"]);
    expect(await askWordHelper(client, { context, kind: "spelling", childText: "  " })).toEqual({ kind: "needs_words" });
    expect(await askWordHelper(client, { context, kind: "spelling", childText: "My email is pip@example.com and the big dragon said hi." })).toEqual({ kind: "stood_down" });
    expect(net.calls).toHaveLength(0);
  });

  it.each(standDownPhrases.map((phrase) => phrase.join(" ")))("stands down without a call on %j, as Story Coach does (SS-210)", async (phrase) => {
    for (const kind of ["spelling", "stronger"] as const) {
      const { client, net } = helperClient(["big => huge"]);
      expect(await askWordHelper(client, { context, kind, childText: `The big bear said ${phrase} today.` })).toEqual({ kind: "stood_down" });
      expect(net.calls).toHaveLength(0);
    }
  });

  it.each(["A big man told the kid it was a little secret and not to tell her mom.", "Nobody would MISS the big bear.", "The big bear did not tell anyone!"])(
    "stands down on %j",
    async (childText) => {
      const { client, net } = helperClient(["big => huge"]);
      expect(await askWordHelper(client, { context, kind: "stronger", childText })).toEqual({ kind: "stood_down" });
      expect(net.calls).toHaveLength(0);
    },
  );

  it.each(["The big fairy kept the party a secret.", "Nobody would believe the big frog could fly.", "The secret door was big, little and green."])(
    "still helps on %j",
    async (childText) => {
      const { client, net } = helperClient(["big => huge"]);
      expect(await askWordHelper(client, { context, kind: "stronger", childText })).toMatchObject({ kind: "suggestions" });
      expect(net.calls).toHaveLength(1);
    },
  );

  it("needs Light or Full, checked by the client on the server; refusals and failures are never retried around", async () => {
    expect(aiFeatureSpecs.word_helper).toMatchObject({ minimumLevel: "light", outputKind: "text", rateLimitCost: 1 });
    expect(aiLevelAllows("off", "word_helper")).toBe(false);
    const off: AiAccessCheck = { authorize: async () => ({ allowed: true, aiLevel: "off" }) };
    const denied: AiAccessCheck = { authorize: async () => ({ allowed: false }) };
    for (const [overrides, reason] of [
      [{ accessCheck: off }, "ai_level_too_low"],
      [{ accessCheck: denied }, "access_denied"],
      [{ rateLimiter: { consume: async () => false } }, "rate_limited"],
      [{ registry: vendorTerms }, "provider_not_enabled"],
    ] as const) {
      const { client, net } = helperClient(["big => huge"], overrides);
      await expect(askWordHelper(client, { context, kind: "stronger", childText: words })).rejects.toBeInstanceOf(AiRefusedError);
      await expect(askWordHelper(client, { context, kind: "stronger", childText: words })).rejects.toMatchObject({ reason });
      expect(net.calls).toHaveLength(0);
    }
    const failing = createAiClient(baseDeps({ fetch: recordingFetch(() => new Response("nope", { status: 500 })).fetch }));
    await expect(askWordHelper(failing, { context, kind: "stronger", childText: words })).rejects.toBeInstanceOf(AiProviderError);
  });
});
