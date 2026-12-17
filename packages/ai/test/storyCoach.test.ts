import { describe, expect, it } from "vitest";
import { createAiClient, type AiClient } from "../src/client";
import { AiOutputBlockedError, AiProviderError, AiRefusedError } from "../src/errors";
import type { AiAccessCheck } from "../src/hooks";
import { safeTextFallback } from "../src/moderation/fallbacks";
import { createTextModerator } from "../src/moderation/textModerator";
import { vendorTerms } from "../src/providers";
import {
  askStoryCoach,
  checkCoachQuestion,
  maxStoryCoachAttempts,
  readStoryCoachOutput,
  storyCoachInstructions,
  storyCoachModel,
  storyCoachNoAnswer,
  storyCoachRequest,
} from "../src/storyCoach";
import { baseDeps, memoryFlagRecorder, memoryRecorder, recordingFetch, recordingLogger, syntheticChildWords } from "./helpers";

// Synthetic data only (CLAUDE.md): made-up IDs, characters and words.

const context = { familyId: "fam_test_1", childProfileId: "kid_test_1", bookId: "book_test_1", pageId: "page_test_1" };

/** A Messages API response with `text` as its one text block. */
function messagesResponse(text: string, stopReason = "end_turn"): Response {
  return Response.json({
    id: "msg_test",
    type: "message",
    role: "assistant",
    model: storyCoachModel,
    content: [
      { type: "thinking", thinking: "" },
      { type: "text", text },
    ],
    stop_reason: stopReason,
  });
}

/** A fetch that answers each call with the next text in `answers` (the last one repeats). */
function scriptedFetch(answers: readonly string[]) {
  let i = 0;
  return recordingFetch(() => messagesResponse(answers[Math.min(i++, answers.length - 1)] ?? ""));
}

function coachClient(answers: readonly string[], overrides: Parameters<typeof baseDeps>[0] = {}) {
  const net = scriptedFetch(answers);
  const useRecorder = memoryRecorder();
  const client = createAiClient(baseDeps({ fetch: net.fetch, useRecorder, ...overrides }));
  return { client, net, useRecorder };
}

describe("checkCoachQuestion: only open questions pass", () => {
  it.each([
    "What does the castle smell like?",
    "What sound does Pip hear in the dark?",
    "Who is waiting at the top of the tower?",
    "How does the purple dragon feel in the cave?",
    "Where could the dragon go to feel brave?",
    "Why is the dragon scared of the dark?",
    "Which friend would you like to meet the dragon?",
    "  What   is in the dragon’s pocket?  ",
  ])("passes %j", (text) => {
    const check = checkCoachQuestion(text);
    expect(check.ok).toBe(true);
    if (check.ok) expect(check.question).toBe(text.trim().split(/\s+/u).join(" "));
  });

  it.each([
    ["", "empty"],
    ["   ", "empty"],
    ["The dragon flew over the castle.", "statement"],
    ["The dragon flew over the castle. What happens next?", "statement"],
    ["What happens next? Who is there?", "not_one_question"],
    ["Once upon a time a dragon lived in a cave.", "statement"],
    ["The dragon roared, didn't it?", "not_open_question"],
    ["Does the dragon find a golden key?", "not_open_question"],
    ["Could the dragon fly to the moon?", "not_open_question"],
    ["What if the dragon found a golden key?", "suggests_story"],
    ["How about the dragon meets a knight?", "suggests_story"],
    ["Why not have the dragon fly away?", "suggests_story"],
    ["What happens when suddenly a storm arrives?", "suggests_story"],
    ["What would happen, maybe the dragon sneezes?", "suggests_story"],
    ['What does the dragon say, "hello"?', "quotes"],
    ["What do I think the dragon sees?", "persona"],
    ["What should we write about the dragon?", "persona"],
    ["What makes my friend the dragon sad?", "persona"],
    ["What?", "too_short"],
    ["What does the dragon see\nin the cave?", "several_lines"],
    ["What does the big purple dragon with the shiny golden wings see when it flies over the castle?", "too_long"],
    [`What ${"very ".repeat(40)}big dragon?`, "too_long"],
    ["What does the dragon see!", "statement"],
    ["What does the dragon see; who knows?", "statement"],
  ])("rejects %j as %s", (text, reason) => {
    expect(checkCoachQuestion(text)).toEqual({ ok: false, reason });
  });

  it("passes the fixed fallback question, so even the fallback is only a question", () => {
    const fallback = safeTextFallback("story_coach");
    expect(fallback).not.toBeNull();
    expect(checkCoachQuestion(fallback ?? "").ok).toBe(true);
  });

  it("checks a long hostile output quickly", () => {
    const hostile = `What ${"? ".repeat(50_000)}`;
    const start = performance.now();
    expect(checkCoachQuestion(hostile).ok).toBe(false);
    expect(performance.now() - start).toBeLessThan(200);
  });
});

describe("the Story Coach request", () => {
  it("starts from the child's own words, through the gateway to Anthropic, with no history or persona", () => {
    const request = storyCoachRequest({ ...context, feature: "story_coach" }, syntheticChildWords);
    expect(request.childInput).toEqual({ kind: "text", text: syntheticChildWords });
    expect(request.provider).toBe("anthropic");
    expect(request.path).toBe("v1/messages");
    expect(request.model).toBe(storyCoachModel);
    const body = request.body as { system: string; messages: { role: string; content: string }[] };
    // One user turn: this page's words only. No earlier questions, no memory.
    expect(body.messages).toHaveLength(1);
    expect(body.messages[0]?.role).toBe("user");
    expect(body.messages[0]?.content).toContain(syntheticChildWords);
    expect(body.system).toBe(storyCoachInstructions);
    expect(JSON.stringify(body)).not.toContain("fam_test_1");
    expect(JSON.stringify(body)).not.toContain("kid_test_1");
    // Sampling parameters are refused by current models.
    expect(body).not.toHaveProperty("temperature");
  });

  it("reads only the text blocks, and reads a refusal, a cut-off or a blank answer as our own no-answer text", async () => {
    const noAnswer = { kind: "text", text: storyCoachNoAnswer };
    expect(await readStoryCoachOutput(messagesResponse("What does the cave smell like?"))).toEqual({ kind: "text", text: "What does the cave smell like?" });
    expect(await readStoryCoachOutput(messagesResponse("What does", "max_tokens"))).toEqual(noAnswer);
    expect(await readStoryCoachOutput(messagesResponse("", "refusal"))).toEqual(noAnswer);
    expect(await readStoryCoachOutput(messagesResponse("   "))).toEqual(noAnswer);
    expect(await readStoryCoachOutput(Response.json(null))).toEqual(noAnswer);
    expect(await readStoryCoachOutput(Response.json({ stop_reason: "end_turn", content: "not a list" }))).toEqual(noAnswer);
    // Never a question, so it can't be shown as one.
    expect(checkCoachQuestion(storyCoachNoAnswer).ok).toBe(false);
  });
});

describe("askStoryCoach: asks, never writes", () => {
  it("returns a labelled question with provenance, from one call logged in the AI-use log", async () => {
    const { client, net, useRecorder } = coachClient(["What does the dark cave smell like?"]);
    const out = await askStoryCoach(client, { context, childText: syntheticChildWords }, { logger: recordingLogger().logger });
    expect(out).toEqual({
      kind: "question",
      text: "What does the dark cave smell like?",
      label: { icon: "ai-helper", text: "AI helper", kidText: "A computer helped with this." },
      provenance: { feature: "story_coach", provider: "anthropic", model: storyCoachModel, generatedAt: "2026-12-14T12:00:00.000Z" },
    });
    expect(net.calls).toHaveLength(1);
    expect(useRecorder.entries.map((e) => [e.feature, e.pageId, e.model])).toEqual([["story_coach", "page_test_1", storyCoachModel]]);
  });

  it("throws away a story sentence and asks again", async () => {
    const log = recordingLogger();
    const { client, net, useRecorder } = coachClient(["The dragon flew into the cave and found a key.", "Who lives in the cave?"]);
    const out = await askStoryCoach(client, { context, childText: syntheticChildWords }, { logger: log.logger });
    expect(out).toMatchObject({ kind: "question", text: "Who lives in the cave?" });
    expect(net.calls).toHaveLength(2);
    // Every model call is logged, the rejected one too.
    expect(useRecorder.entries).toHaveLength(2);
    expect(log.lines).toContainEqual({ level: "warn", event: "ai.story_coach.rejected", fields: { feature: "story_coach", reason: "statement", attempt: 1 } });
    // Never the text.
    expect(JSON.stringify(log.lines)).not.toContain("dragon");
  });

  it("falls back to our own fixed question after the last try, without provenance", async () => {
    const { client, net } = coachClient(["What if the dragon found a key?"]);
    const out = await askStoryCoach(client, { context, childText: syntheticChildWords }, { logger: recordingLogger().logger });
    expect(out).toEqual({
      kind: "question",
      text: safeTextFallback("story_coach"),
      label: { icon: "ai-helper", text: "AI helper", kidText: "A computer helped with this." },
      provenance: null,
    });
    expect(net.calls).toHaveLength(maxStoryCoachAttempts);
  });

  it("treats a refusal or a cut-off answer as a failed try, with the production moderator: asked again, each call logged", async () => {
    let call = 0;
    const net = recordingFetch(() => (++call === 1 ? messagesResponse("", "refusal") : call === 2 ? messagesResponse("What does", "max_tokens") : messagesResponse("Who is in the cave?")));
    const useRecorder = memoryRecorder();
    const flags = memoryFlagRecorder();
    const log = recordingLogger();
    const client = createAiClient(baseDeps({ fetch: net.fetch, moderator: createTextModerator(), flagRecorder: flags, useRecorder }));
    const out = await askStoryCoach(client, { context, childText: syntheticChildWords }, { logger: log.logger });
    expect(out).toMatchObject({ kind: "question", text: "Who is in the cave?" });
    expect(net.calls).toHaveLength(3);
    expect(useRecorder.entries).toHaveLength(3);
    expect(flags.entries).toHaveLength(0);
    expect(log.lines).toContainEqual({ level: "warn", event: "ai.story_coach.rejected", fields: { feature: "story_coach", reason: "no_answer", attempt: 1 } });
  });

  it("shows our fixed question when every try is refused, with the production moderator", async () => {
    const net = recordingFetch(() => messagesResponse("", "refusal"));
    const useRecorder = memoryRecorder();
    const client = createAiClient(baseDeps({ fetch: net.fetch, moderator: createTextModerator(), useRecorder }));
    const out = await askStoryCoach(client, { context, childText: syntheticChildWords }, { logger: recordingLogger().logger });
    expect(out).toMatchObject({ kind: "question", text: safeTextFallback("story_coach"), provenance: null });
    expect(net.calls).toHaveLength(maxStoryCoachAttempts);
    expect(useRecorder.entries).toHaveLength(maxStoryCoachAttempts);
  });

  it("shows moderation's fixed question when the output is flagged, and doesn't ask again", async () => {
    const flags = memoryFlagRecorder();
    const { client, net } = coachClient(["What is your phone number?"], { moderator: createTextModerator(), flagRecorder: flags });
    const out = await askStoryCoach(client, { context, childText: syntheticChildWords }, { logger: recordingLogger().logger });
    expect(out).toMatchObject({ kind: "question", text: safeTextFallback("story_coach"), provenance: null });
    expect(net.calls).toHaveLength(1);
    expect(flags.entries).toHaveLength(1);
  });

  it("passes every coach output through text moderation", async () => {
    const seen: string[] = [];
    const { client } = coachClient(["Who is hiding behind the big tree?"], {
      moderator: { moderate: async (output) => (output.kind === "text" && seen.push(output.text), { decision: "allow" }) },
    });
    await askStoryCoach(client, { context, childText: syntheticChildWords }, { logger: recordingLogger().logger });
    expect(seen).toEqual(["Who is hiding behind the big tree?"]);
  });

  it("makes no call when the page has no words yet", async () => {
    const { client, net } = coachClient(["Who is there?"]);
    expect(await askStoryCoach(client, { context, childText: "  \n " })).toEqual({ kind: "needs_words" });
    expect(net.calls).toHaveLength(0);
  });

  it.each([
    ["personal information", "My phone number is 555 123 4567 and the dragon is big."],
    ["a possible sign of harm", "The girl wanted to kill herself in the cave."],
    ["a medium-severity word", "The dragon said shit and ran away."],
  ])("stands down without a call when the child's words hold %s", async (_what, childText) => {
    const log = recordingLogger();
    const { client, net } = coachClient(["Who is there?"]);
    expect(await askStoryCoach(client, { context, childText }, { logger: log.logger })).toEqual({ kind: "stood_down" });
    expect(net.calls).toHaveLength(0);
    expect(JSON.stringify(log.lines)).not.toContain("dragon");
  });

  it("still coaches on fantasy adventure words", async () => {
    const { client, net } = coachClient(["Who is the knight fighting?"]);
    const out = await askStoryCoach(client, { context, childText: "The brave knight fought the dragon with a wooden sword." }, { logger: recordingLogger().logger });
    expect(out).toMatchObject({ kind: "question" });
    expect(net.calls).toHaveLength(1);
  });
});

describe("askStoryCoach: fails closed", () => {
  async function thrown(promise: Promise<unknown>): Promise<unknown> {
    return promise.then(
      () => null,
      (e: unknown) => e,
    );
  }

  it("refuses at AI level Off, on the server, with no call", async () => {
    const off: AiAccessCheck = { authorize: async () => ({ allowed: true, aiLevel: "off" }) };
    const { client, net } = coachClient(["Who is there?"], { accessCheck: off });
    const error = await thrown(askStoryCoach(client, { context, childText: syntheticChildWords }));
    expect(error).toBeInstanceOf(AiRefusedError);
    expect((error as AiRefusedError).reason).toBe("ai_level_too_low");
    expect(net.calls).toHaveLength(0);
  });

  it.each(["light", "full"] as const)("is allowed at AI level %s", async (aiLevel) => {
    const level: AiAccessCheck = { authorize: async () => ({ allowed: true, aiLevel }) };
    const { client } = coachClient(["Who is there in the cave?"], { accessCheck: level });
    expect(await askStoryCoach(client, { context, childText: syntheticChildWords }, { logger: recordingLogger().logger })).toMatchObject({ kind: "question" });
  });

  it("refuses with the committed registry: no provider has signed terms (SS-116)", async () => {
    const { client, net } = coachClient(["Who is there?"], { registry: vendorTerms });
    const error = await thrown(askStoryCoach(client, { context, childText: syntheticChildWords }));
    expect((error as AiRefusedError).reason).toBe("provider_not_enabled");
    expect(net.calls).toHaveLength(0);
  });

  it("refuses with no gateway config", async () => {
    const { client } = coachClient(["Who is there?"], { config: null });
    expect(((await thrown(askStoryCoach(client, { context, childText: syntheticChildWords }))) as AiRefusedError).reason).toBe("not_configured");
  });

  it("doesn't retry around a provider failure or a blocked output", async () => {
    const failing = recordingFetch(() => new Response("nope", { status: 500 }));
    const client = createAiClient(baseDeps({ fetch: failing.fetch }));
    expect(await thrown(askStoryCoach(client, { context, childText: syntheticChildWords }))).toBeInstanceOf(AiProviderError);
    expect(failing.calls).toHaveLength(1);

    const blocking: AiClient = {
      run: async () => {
        throw new AiOutputBlockedError("moderation_unavailable");
      },
    };
    expect(await thrown(askStoryCoach(blocking, { context, childText: syntheticChildWords }))).toBeInstanceOf(AiOutputBlockedError);
  });
});
