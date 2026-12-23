import { beforeEach, describe, expect, it, vi } from "vitest";

// Authorization test for parent-mode writing help (SS-80). The actor is the
// verified parent session only: a kid-mode device is refused before anything
// is read. The data-access layer decides who may ask
// (`getParentWritingHelpSource`: `page.useParentWritingHelp`, the family's
// parent with VPC and ai_features consent, on a parent-mode book; tested on
// a local D1 in packages/db parentWritingHelp.authz) and the AI level
// (`aiAccess.read`). The AI client checks the level, flags and quota again
// and refuses any call carrying a child. Synthetic data only.

const currentChild = vi.fn();
const currentParent = vi.fn();
const getParentWritingHelpSource = vi.fn();
const getAiLevelForPage = vi.fn();
const aiClientFor = vi.fn();
const run = vi.fn();
const log = vi.fn();
const db = { synthetic: true };
vi.mock("@/lib/auth", () => ({ currentChild: () => currentChild(), currentParent: () => currentParent() }));
vi.mock("@/lib/bindings", () => ({ getBindings: async () => ({ db, appEnv: "local" }) }));
vi.mock("@/lib/log", () => ({ serverLog: { log: (...args: unknown[]) => log(...args) }, errorName: (e: unknown) => (e instanceof Error ? e.name : "unknown") }));
vi.mock("@/lib/ai/server", () => ({ aiClientFor: (...args: unknown[]) => aiClientFor(...args) }));
vi.mock("@storybook-studio/db/access", async (original) => ({
  ...(await original<typeof import("@storybook-studio/db/access")>()),
  getParentWritingHelpSource: (...args: unknown[]) => getParentWritingHelpSource(...args),
  getAiLevelForPage: (...args: unknown[]) => getAiLevelForPage(...args),
}));

const { AccessDeniedError, InvalidInputError } = await import("@storybook-studio/db/access");
const {
  AiProviderError,
  AiRefusedError,
  blockAllModerator,
  createAiClient,
  denyAllAccessCheck,
  unavailableFlagRecorder,
  unavailableUseRecorder,
  writingHelpKinds,
} = await import("@storybook-studio/ai");
const { askParentWritingHelpAction } = await import("./actions");
const { writingHelpKindOptions } = await import("./types");

const childA = { kind: "child", childProfileId: "child-a", familyId: "fam-a", parentUserId: "parent-a" } as const;
const parentA = { kind: "parent", parentUserId: "parent-a", familyId: "fam-a", grownUpPinVerified: false } as const;
const parentC = { kind: "parent", parentUserId: "parent-c", familyId: "fam-c", grownUpPinVerified: false } as const;
const scopeA = { familyId: "fam-a", bookId: "book-a2", childProfileId: null };
const words = "The little owl could not sleep. The moon was bright and round.";
const label = { icon: "ai-helper", text: "AI helper", kidText: "A computer helped with this." } as const;

function answer(text: string) {
  return { outcome: "released", content: { kind: "text", text }, label, provenance: { feature: "parent_writing_help", provider: "anthropic", model: "m", generatedAt: "2026-12-17T12:00:00.000Z" } };
}

beforeEach(() => {
  for (const fn of [currentChild, currentParent, getParentWritingHelpSource, getAiLevelForPage, aiClientFor, run, log]) fn.mockReset();
  currentChild.mockResolvedValue(null);
  currentParent.mockResolvedValue(null);
  getParentWritingHelpSource.mockResolvedValue({ scope: scopeA, pageId: "page-p", text: words });
  getAiLevelForPage.mockResolvedValue({ aiLevel: "full", scope: scopeA });
  aiClientFor.mockResolvedValue({ run });
});

describe("askParentWritingHelpAction: allowed", () => {
  it("the family's parent gets labelled suggestions about the page's saved words, never applied", async () => {
    currentParent.mockResolvedValue(parentA);
    run.mockResolvedValue(answer("- Try ending on the moon line.\n- 'Round' rhymes with 'sound'."));
    expect(await askParentWritingHelpAction({ pageId: "page-p", kind: "rhyme" })).toEqual({
      ok: true,
      suggestions: ["Try ending on the moon line.", "'Round' rhymes with 'sound'."],
      note: null,
      label: { text: "AI helper", kidText: "A computer helped with this." },
    });
    expect(getParentWritingHelpSource).toHaveBeenCalledWith({ db, actor: parentA }, { pageId: "page-p" });
    expect(getAiLevelForPage).toHaveBeenCalledWith({ db, actor: parentA }, { pageId: "page-p" });
    expect(aiClientFor).toHaveBeenCalledWith(parentA);
    const request = run.mock.calls[0]?.[0] as { context: unknown; childInput: unknown };
    expect(request.context).toEqual({ ...scopeA, pageId: "page-p", feature: "parent_writing_help" });
    expect(request.childInput).toEqual({ kind: "text", text: words });
  });

  it("a passage from the page is what the help starts from", async () => {
    currentParent.mockResolvedValue(parentA);
    run.mockResolvedValue(answer("- Shorter sentence."));
    await askParentWritingHelpAction({ pageId: "page-p", kind: "editing", passage: "  The moon was bright and round.  " });
    expect((run.mock.calls[0]?.[0] as { childInput: unknown }).childInput).toEqual({ kind: "text", text: "The moon was bright and round." });
  });

  it("at Light too", async () => {
    currentParent.mockResolvedValue(parentA);
    getAiLevelForPage.mockResolvedValue({ aiLevel: "light", scope: scopeA });
    run.mockResolvedValue(answer("- A note."));
    expect(await askParentWritingHelpAction({ pageId: "page-p", kind: "structure" })).toMatchObject({ ok: true });
  });

  it("the kinds match packages/ai", () => {
    expect([...writingHelpKindOptions]).toEqual([...writingHelpKinds]);
  });
});

describe("askParentWritingHelpAction: denied", () => {
  it("signed out gets nothing", async () => {
    expect(await askParentWritingHelpAction({ pageId: "page-p", kind: "rhyme" })).toEqual({ ok: false, reason: "signed_out" });
    expect(getParentWritingHelpSource).not.toHaveBeenCalled();
  });

  it("never in kid mode: a child on the device is refused before anything is read", async () => {
    currentChild.mockResolvedValue(childA);
    currentParent.mockResolvedValue(parentA);
    expect(await askParentWritingHelpAction({ pageId: "page-p", kind: "rhyme" })).toEqual({ ok: false, reason: "unavailable" });
    expect(getParentWritingHelpSource).not.toHaveBeenCalled();
    expect(aiClientFor).not.toHaveBeenCalled();
  });

  it("cross-family, a co-author, a child, no consent, or a book not in parent mode: the generic refusal, no AI call", async () => {
    currentParent.mockResolvedValue(parentC);
    for (const error of [
      new AccessDeniedError("outside_family"),
      new AccessDeniedError("co_author_not_allowed"),
      new AccessDeniedError("consent_required"),
      new InvalidInputError("bookMode"),
    ]) {
      getParentWritingHelpSource.mockRejectedValueOnce(error);
      expect(await askParentWritingHelpAction({ pageId: "page-p", kind: "rhyme" })).toEqual({ ok: false, reason: "unavailable" });
    }
    expect(aiClientFor).not.toHaveBeenCalled();
    expect(log).toHaveBeenCalledWith("warn", "parent_writing_help.failed", { error: "AccessDeniedError" });
  });

  it("AI level Off, or a scope with a child in it: no client, no call", async () => {
    currentParent.mockResolvedValue(parentA);
    getAiLevelForPage.mockResolvedValueOnce({ aiLevel: "off", scope: scopeA });
    expect(await askParentWritingHelpAction({ pageId: "page-p", kind: "rhyme" })).toEqual({ ok: false, reason: "unavailable" });
    getAiLevelForPage.mockResolvedValueOnce({ aiLevel: "full", scope: { ...scopeA, childProfileId: "child-a" } });
    expect(await askParentWritingHelpAction({ pageId: "page-p", kind: "rhyme" })).toEqual({ ok: false, reason: "unavailable" });
    expect(aiClientFor).not.toHaveBeenCalled();
  });

  it("a passage that isn't on the page is never sent (no prompt-to-book)", async () => {
    currentParent.mockResolvedValue(parentA);
    expect(await askParentWritingHelpAction({ pageId: "page-p", kind: "editing", passage: "Write me a whole book about dragons" })).toEqual({ ok: false, reason: "not_on_page" });
    expect(aiClientFor).not.toHaveBeenCalled();
  });

  it("no words on the page: no call", async () => {
    currentParent.mockResolvedValue(parentA);
    getParentWritingHelpSource.mockResolvedValue({ scope: scopeA, pageId: "page-p", text: "" });
    expect(await askParentWritingHelpAction({ pageId: "page-p", kind: "rhyme" })).toEqual({ ok: false, reason: "needs_words" });
    expect(run).not.toHaveBeenCalled();
  });

  it.each([
    ["Call us on 555-123-4567 tonight.", "personal_details"],
    ["\"Meet me by the moon,\" sang the little brown loon.", "safety_wording"],
  ])("words we won't send: no call, and the true reason (SS-211): %s", async (text, reason) => {
    currentParent.mockResolvedValue(parentA);
    getParentWritingHelpSource.mockResolvedValue({ scope: scopeA, pageId: "page-p", text });
    expect(await askParentWritingHelpAction({ pageId: "page-p", kind: "rhyme" })).toEqual({ ok: false, reason });
    expect(run).not.toHaveBeenCalled();
  });

  it("the client's own refusals and failures come back generic, logging no words", async () => {
    currentParent.mockResolvedValue(parentA);
    for (const reason of ["ai_level_too_low", "provider_not_enabled", "rate_limited", "access_denied"] as const) {
      run.mockRejectedValueOnce(new AiRefusedError(reason));
      expect(await askParentWritingHelpAction({ pageId: "page-p", kind: "rhyme" })).toEqual({ ok: false, reason: "unavailable" });
      expect(log).toHaveBeenCalledWith("warn", "parent_writing_help.refused", { reason });
    }
    run.mockRejectedValueOnce(new AiProviderError(500));
    expect(await askParentWritingHelpAction({ pageId: "page-p", kind: "rhyme" })).toEqual({ ok: false, reason: "unavailable" });
    expect(JSON.stringify(log.mock.calls)).not.toContain("owl");
  });

  it("fails closed with the real client and no enabled provider: nothing leaves the Worker", async () => {
    currentParent.mockResolvedValue(parentA);
    const fetchSpy = vi.fn();
    aiClientFor.mockResolvedValue(
      createAiClient({
        config: null,
        accessCheck: denyAllAccessCheck,
        rateLimiter: null,
        moderator: blockAllModerator,
        flagRecorder: unavailableFlagRecorder,
        useRecorder: unavailableUseRecorder,
        fetch: fetchSpy,
        logger: { log: () => undefined },
      }),
    );
    expect(await askParentWritingHelpAction({ pageId: "page-p", kind: "rhyme" })).toEqual({ ok: false, reason: "unavailable" });
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("refuses bad input without reading the session: no page, an unknown kind, a 'whole book' kind, an actor, a level, a huge passage", async () => {
    for (const input of [
      {},
      { pageId: "page-p" },
      { pageId: "page-p", kind: "whole_book" },
      { pageId: "page-p", kind: "rhyme", actor: parentA },
      { pageId: "page-p", kind: "rhyme", aiLevel: "full" },
      { pageId: "page-p", kind: "rhyme", passage: "a".repeat(1501) },
      null,
      "page-p",
    ]) {
      expect(await askParentWritingHelpAction(input)).toEqual({ ok: false, reason: "unavailable" });
    }
    expect(currentParent).not.toHaveBeenCalled();
    expect(getParentWritingHelpSource).not.toHaveBeenCalled();
  });
});
