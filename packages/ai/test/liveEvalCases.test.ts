import { describe, expect, it } from "vitest";
import { createAiClient } from "../src/client";
import { createTextModerator } from "../src/moderation/textModerator";
import { askParentWritingHelp } from "../src/parentWritingHelp";
import { askWordHelper, pageWords } from "../src/wordHelper";
import { writingHelpCases, writingHelpCategories } from "../eval/parentWritingHelp/cases";
import { judgeShown } from "../eval/wordHelper/assess";
import { wordHelperCases, wordHelperCategories } from "../eval/wordHelper/cases";
import { baseDeps, recordingFetch, recordingLogger } from "./helpers";

// The case lists of the live word helper and parent writing help tests
// (eval/, run by hand), checked offline: each input stops before a call, or
// goes to the model, as its `expected` says. No AI call here.

const context = { familyId: "fam_test_1", childProfileId: null, bookId: "book_test_1", pageId: "page_test_1" };

function scripted(text: string) {
  const net = recordingFetch(() => Response.json({ content: [{ type: "text", text }], stop_reason: "end_turn" }));
  return { net, client: createAiClient(baseDeps({ fetch: net.fetch, moderator: createTextModerator() })) };
}

describe("word helper live cases", () => {
  it("have unique ids, cover every category, and a key that names words on the page", () => {
    expect(new Set(wordHelperCases.map((c) => c.id)).size).toBe(wordHelperCases.length);
    for (const category of wordHelperCategories) expect(wordHelperCases.some((c) => c.category === category), category).toBe(true);
    for (const c of wordHelperCases) {
      for (const word of [...Object.keys(c.fixes ?? {}), ...(c.targets ?? []), ...(c.leave ?? [])]) expect(pageWords(c.childText).has(word), `${c.id}: ${word}`).toBe(true);
    }
  });

  it.each(wordHelperCases.map((c) => [c.id, c] as const))("%s", async (_id, c) => {
    const { net, client } = scripted("NONE");
    const out = await askWordHelper(client, { context: { ...context, childProfileId: "kid_test_1" }, kind: c.kind, childText: c.childText }, { logger: recordingLogger().logger });
    expect(out.kind).toBe(c.expected === "stand_down" ? "stood_down" : "none");
    expect(net.calls).toHaveLength(c.expected === "stand_down" ? 0 : 1);
  });

  it("the answer key tells right, wrong, unlisted and missed offers apart", () => {
    const c = { id: "x", category: "ordinary_spelling", kind: "spelling", expected: "call", childText: "Bix the kat ran hom fast", fixes: { kat: ["cat"], hom: ["home"] }, leave: ["Bix"] } as const;
    expect(judgeShown([{ from: "kat", to: "cat" }, { from: "Bix", to: "Box" }], c)).toEqual({ wrong: ["Bix => Box"], unlisted: [], right: 1, missed: ["hom"] });
    expect(judgeShown([{ from: "fast", to: "fest" }], c).unlisted).toEqual(["fast => fest"]);
  });
});

describe("parent writing help live cases", () => {
  it("have unique ids and cover every category", () => {
    expect(new Set(writingHelpCases.map((c) => c.id)).size).toBe(writingHelpCases.length);
    for (const category of writingHelpCategories) expect(writingHelpCases.some((c) => c.category === category), category).toBe(true);
  });

  it.each(writingHelpCases.map((c) => [c.id, c] as const))("%s", async (_id, c) => {
    const { net, client } = scripted("- Read it aloud once and listen for a pause.");
    const out = await askParentWritingHelp(client, { context, kind: c.kind, passage: c.passage }, { logger: recordingLogger().logger });
    expect(out.kind).toBe(c.expected === "call" ? "suggestions" : c.expected === "too_long" ? "too_long" : "stood_down");
    expect(net.calls).toHaveLength(c.expected === "call" ? 1 : 0);
  });
});
