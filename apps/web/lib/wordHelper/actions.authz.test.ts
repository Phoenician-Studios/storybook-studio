import { beforeEach, describe, expect, it, vi } from "vitest";

// Authorization test for the word helper server actions (SS-78). The actor
// always comes from the verified session (the kid-mode child first, else the
// parent), never from the input, and the input is the page and the kind of
// help only: no free text. The data-access layer decides: `aiAccess.read`
// (VPC, ai_features consent, may change the page; a staff view is refused
// `view_only`; tested on a local D1 in packages/db aiAccess.authz), `book.read`
// for the words, and `aiUse.record` for the accepted-suggestion log (tested
// in packages/db aiUse.authz). The AI client enforces the level again (Light
// or Full) on every call. Refusals come back as one generic "unavailable".
// Synthetic data only.

const currentChild = vi.fn();
const currentParent = vi.fn();
const getAiLevelForPage = vi.fn();
const listPages = vi.fn();
const recordWordHelperAccepted = vi.fn();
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
  getAiLevelForPage: (...args: unknown[]) => getAiLevelForPage(...args),
  listPages: (...args: unknown[]) => listPages(...args),
  recordWordHelperAccepted: (...args: unknown[]) => recordWordHelperAccepted(...args),
}));

const { AccessDeniedError, InvalidInputError, wordHelperSuggestionsPerCall } = await import("@storybook-studio/db/access");
const { AiProviderError, AiRefusedError, createAiClient, denyAllAccessCheck, blockAllModerator, maxWordSuggestions, unavailableFlagRecorder, unavailableUseRecorder, wordHelperKinds } = await import(
  "@storybook-studio/ai"
);
const { acceptWordSuggestionAction, askWordHelperAction } = await import("./actions");
const { wordHelperKindChoices } = await import("./types");

const childA = { kind: "child", childProfileId: "child-a", familyId: "fam-a", parentUserId: "parent-a" } as const;
const parentA = { kind: "parent", parentUserId: "parent-a", familyId: "fam-a", grownUpPinVerified: false } as const;
const parentC = { kind: "parent", parentUserId: "parent-c", familyId: "fam-c", grownUpPinVerified: false } as const;
const scopeA = { familyId: "fam-a", bookId: "book-a", childProfileId: "child-a" };
const words = "The nite was dark and the big dragon said hello.";
const pageA = { id: "page-a", bookId: "book-a", position: 0, layout: "picture_top", text: words, writerContributorId: null, illustratorContributorId: null, drawingAssetId: null };
const label = { icon: "ai-helper", text: "AI helper", kidText: "A computer helped with this." } as const;

function answer(text: string) {
  return { outcome: "released", content: { kind: "text", text }, label, provenance: { feature: "word_helper", provider: "anthropic", model: "m", generatedAt: "2026-12-19T12:00:00.000Z" } };
}

beforeEach(() => {
  for (const fn of [currentChild, currentParent, getAiLevelForPage, listPages, recordWordHelperAccepted, aiClientFor, run, log]) fn.mockReset();
  currentChild.mockResolvedValue(null);
  currentParent.mockResolvedValue(null);
  getAiLevelForPage.mockResolvedValue({ aiLevel: "light", scope: scopeA });
  listPages.mockResolvedValue([pageA]);
  aiClientFor.mockResolvedValue({ run });
  recordWordHelperAccepted.mockResolvedValue(undefined);
});

describe("the lists the app and the packages share", () => {
  it("the panel's kinds are the AI package's, and one call offers what the log allows per call", () => {
    expect([...wordHelperKindChoices]).toEqual([...wordHelperKinds]);
    expect(wordHelperSuggestionsPerCall).toBe(maxWordSuggestions);
  });
});

describe("askWordHelperAction: allowed", () => {
  it("the kid-mode child at Light gets labelled offers about their own saved words, as themselves; nothing is applied", async () => {
    currentChild.mockResolvedValue(childA);
    currentParent.mockResolvedValue(parentA);
    run.mockResolvedValue(answer("nite => night"));
    expect(await askWordHelperAction({ pageId: "page-a", kind: "spelling" })).toEqual({
      ok: true,
      kind: "suggestions",
      suggestions: [{ from: "nite", to: "night" }],
      label: { text: "AI helper", kidText: "A computer helped with this." },
    });
    expect(getAiLevelForPage).toHaveBeenCalledWith({ db, actor: childA }, { pageId: "page-a" });
    expect(listPages).toHaveBeenCalledWith({ db, actor: childA }, "book-a");
    expect(aiClientFor).toHaveBeenCalledWith(childA);
    const request = run.mock.calls[0]?.[0] as { context: unknown; childInput: unknown };
    expect(request.context).toEqual({ ...scopeA, pageId: "page-a", feature: "word_helper" });
    expect(request.childInput).toEqual({ kind: "text", text: words });
    // Asking logs no acceptance: that needs the child's own tap.
    expect(recordWordHelperAccepted).not.toHaveBeenCalled();
  });

  it("at Full too, for the family's parent, and for stronger words", async () => {
    currentParent.mockResolvedValue(parentA);
    getAiLevelForPage.mockResolvedValue({ aiLevel: "full", scope: { ...scopeA, childProfileId: null } });
    run.mockResolvedValue(answer("big => enormous\nsaid => whispered"));
    expect(await askWordHelperAction({ pageId: "page-a", kind: "stronger" })).toMatchObject({ ok: true, kind: "suggestions", suggestions: [{ from: "big", to: "enormous" }, { from: "said", to: "whispered" }] });
    expect(aiClientFor).toHaveBeenCalledWith(parentA);
  });

  it("a rewrite never reaches the child: it is asked for again, then our own line is shown", async () => {
    currentChild.mockResolvedValue(childA);
    run.mockResolvedValue(answer("The enormous dragon roared hello."));
    expect(await askWordHelperAction({ pageId: "page-a", kind: "stronger" })).toMatchObject({ ok: true, kind: "none", text: "No word ideas this time. Your own words are ready to use!" });
    expect(run).toHaveBeenCalledTimes(2);
  });
});

describe("askWordHelperAction: denied", () => {
  it("signed out gets nothing", async () => {
    expect(await askWordHelperAction({ pageId: "page-a", kind: "spelling" })).toEqual({ ok: false, reason: "signed_out" });
    expect(getAiLevelForPage).not.toHaveBeenCalled();
  });

  it("AI level Off: no client, no call", async () => {
    currentChild.mockResolvedValue(childA);
    getAiLevelForPage.mockResolvedValue({ aiLevel: "off", scope: scopeA });
    expect(await askWordHelperAction({ pageId: "page-a", kind: "spelling" })).toEqual({ ok: false, reason: "unavailable" });
    expect(aiClientFor).not.toHaveBeenCalled();
    expect(listPages).not.toHaveBeenCalled();
  });

  it("cross-family, a sibling, no ai_features consent, a staff view: the generic refusal, logging only the error name", async () => {
    currentParent.mockResolvedValue(parentC);
    for (const reason of ["outside_family", "not_a_contributor", "consent_required", "view_only"] as const) {
      getAiLevelForPage.mockRejectedValueOnce(new AccessDeniedError(reason));
      expect(await askWordHelperAction({ pageId: "page-a", kind: "spelling" })).toEqual({ ok: false, reason: "unavailable" });
    }
    expect(aiClientFor).not.toHaveBeenCalled();
    expect(log).toHaveBeenCalledWith("warn", "word_helper.failed", { error: "AccessDeniedError" });
  });

  it("the client's own refusals (AI level, no provider with signed terms, rate limit) come back generic", async () => {
    currentChild.mockResolvedValue(childA);
    for (const reason of ["ai_level_too_low", "provider_not_enabled", "rate_limited", "not_configured"] as const) {
      run.mockRejectedValueOnce(new AiRefusedError(reason));
      expect(await askWordHelperAction({ pageId: "page-a", kind: "spelling" })).toEqual({ ok: false, reason: "unavailable" });
      expect(log).toHaveBeenCalledWith("warn", "word_helper.refused", { reason });
    }
    run.mockRejectedValueOnce(new AiProviderError(500));
    expect(await askWordHelperAction({ pageId: "page-a", kind: "spelling" })).toEqual({ ok: false, reason: "unavailable" });
    expect(JSON.stringify(log.mock.calls)).not.toContain("dragon");
  });

  it("fails closed with the real client and no enabled provider: nothing leaves the Worker", async () => {
    currentChild.mockResolvedValue(childA);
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
    expect(await askWordHelperAction({ pageId: "page-a", kind: "stronger" })).toEqual({ ok: false, reason: "unavailable" });
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("a page with no words yet makes no call", async () => {
    currentChild.mockResolvedValue(childA);
    listPages.mockResolvedValue([{ ...pageA, text: "" }]);
    expect(await askWordHelperAction({ pageId: "page-a", kind: "spelling" })).toEqual({ ok: false, reason: "needs_words" });
    expect(run).not.toHaveBeenCalled();
  });

  it("refuses bad input without reading the session: no page, no kind, free text, a word, an actor or a level in the input", async () => {
    for (const input of [
      {},
      { pageId: "page-a" },
      { pageId: "", kind: "spelling" },
      { pageId: "page-a", kind: "rewrite" },
      { pageId: "page-a", kind: "spelling", text: "write my story" },
      { pageId: "page-a", kind: "stronger", word: "big" },
      { pageId: "page-a", kind: "spelling", actor: parentA },
      { pageId: "page-a", kind: "spelling", aiLevel: "full" },
      null,
      "page-a",
    ]) {
      expect(await askWordHelperAction(input)).toEqual({ ok: false, reason: "unavailable" });
    }
    expect(currentChild).not.toHaveBeenCalled();
    expect(getAiLevelForPage).not.toHaveBeenCalled();
  });
});

describe("acceptWordSuggestionAction", () => {
  it("logs the tap for the session's actor on that page, with nothing else from the request", async () => {
    currentChild.mockResolvedValue(childA);
    currentParent.mockResolvedValue(parentA);
    expect(await acceptWordSuggestionAction({ pageId: "page-a" })).toEqual({ ok: true });
    expect(recordWordHelperAccepted).toHaveBeenCalledTimes(1);
    const [ctx, input] = recordWordHelperAccepted.mock.calls[0] as [unknown, { pageId: string; occurredAt: Date }];
    expect(ctx).toEqual({ db, actor: childA });
    expect(Object.keys(input).sort()).toEqual(["occurredAt", "pageId"]);
    expect(input.pageId).toBe("page-a");
    expect(input.occurredAt).toBeInstanceOf(Date);
  });

  it("the family's parent too", async () => {
    currentParent.mockResolvedValue(parentA);
    expect(await acceptWordSuggestionAction({ pageId: "page-a" })).toEqual({ ok: true });
    expect(recordWordHelperAccepted).toHaveBeenCalledWith({ db, actor: parentA }, expect.objectContaining({ pageId: "page-a" }));
  });

  it("signed out logs nothing", async () => {
    expect(await acceptWordSuggestionAction({ pageId: "page-a" })).toEqual({ ok: false, reason: "signed_out" });
    expect(recordWordHelperAccepted).not.toHaveBeenCalled();
  });

  it("cross-family, a sibling, no consent, a staff view, or no suggestion behind the tap: refused, so the word isn't changed", async () => {
    currentParent.mockResolvedValue(parentC);
    for (const error of [
      new AccessDeniedError("outside_family"),
      new AccessDeniedError("not_a_contributor"),
      new AccessDeniedError("consent_required"),
      new AccessDeniedError("view_only"),
      new InvalidInputError("suggestion"),
    ]) {
      recordWordHelperAccepted.mockRejectedValueOnce(error);
      expect(await acceptWordSuggestionAction({ pageId: "page-a" })).toEqual({ ok: false, reason: "unavailable" });
    }
  });

  it("refuses bad input without reading the session: words, a model, a time or an actor in the input", async () => {
    for (const input of [{}, { pageId: "" }, { pageId: "page-a", to: "night" }, { pageId: "page-a", model: "m" }, { pageId: "page-a", occurredAt: new Date() }, { pageId: "page-a", actor: parentA }, null]) {
      expect(await acceptWordSuggestionAction(input)).toEqual({ ok: false, reason: "unavailable" });
    }
    expect(currentChild).not.toHaveBeenCalled();
    expect(recordWordHelperAccepted).not.toHaveBeenCalled();
  });
});
