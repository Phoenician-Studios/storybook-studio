import { beforeEach, describe, expect, it, vi } from "vitest";

// Authorization test for "Help me", the Story Coach server action (SS-77).
// The actor always comes from the verified session (the kid-mode child
// first, else the parent), never from the input, and the input is the page
// only: no free text. The data-access layer decides: `aiAccess.read` (VPC,
// ai_features consent, may change the page; tested on a local D1 in
// packages/db aiAccess.authz) and `book.read` for the words. The AI client
// enforces the level again (Light or Full) on every call. Refusals come back
// as one generic "unavailable". Synthetic data only.

const currentChild = vi.fn();
const currentParent = vi.fn();
const getAiLevelForPage = vi.fn();
const listPages = vi.fn();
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
}));

const { AccessDeniedError } = await import("@storybook-studio/db/access");
const { AiProviderError, AiRefusedError, createAiClient, denyAllAccessCheck, blockAllModerator, unavailableFlagRecorder, unavailableUseRecorder } = await import(
  "@storybook-studio/ai"
);
const { askStoryCoachAction } = await import("./actions");

const childA = { kind: "child", childProfileId: "child-a", familyId: "fam-a", parentUserId: "parent-a" } as const;
const parentA = { kind: "parent", parentUserId: "parent-a", familyId: "fam-a", grownUpPinVerified: false } as const;
const parentC = { kind: "parent", parentUserId: "parent-c", familyId: "fam-c", grownUpPinVerified: false } as const;
const scopeA = { familyId: "fam-a", bookId: "book-a", childProfileId: "child-a" };
const words = "The purple dragon was scared of the dark cave.";
const pageA = { id: "page-a", bookId: "book-a", position: 0, layout: "picture_top", text: words, writerContributorId: null, illustratorContributorId: null, drawingAssetId: null };
const label = { icon: "ai-helper", text: "AI helper", kidText: "A computer helped with this." } as const;

function answer(text: string) {
  return { outcome: "released", content: { kind: "text", text }, label, provenance: { feature: "story_coach", provider: "anthropic", model: "m", generatedAt: "2026-12-14T12:00:00.000Z" } };
}

beforeEach(() => {
  for (const fn of [currentChild, currentParent, getAiLevelForPage, listPages, aiClientFor, run, log]) fn.mockReset();
  currentChild.mockResolvedValue(null);
  currentParent.mockResolvedValue(null);
  getAiLevelForPage.mockResolvedValue({ aiLevel: "light", scope: scopeA });
  listPages.mockResolvedValue([pageA]);
  aiClientFor.mockResolvedValue({ run });
});

describe("askStoryCoachAction: allowed", () => {
  it("the kid-mode child at Light gets one labelled question about their own words, as themselves", async () => {
    currentChild.mockResolvedValue(childA);
    currentParent.mockResolvedValue(parentA);
    run.mockResolvedValue(answer("What does the dark cave smell like?"));
    expect(await askStoryCoachAction({ pageId: "page-a" })).toEqual({
      ok: true,
      question: { text: "What does the dark cave smell like?", label: { text: "AI helper", kidText: "A computer helped with this." } },
    });
    expect(getAiLevelForPage).toHaveBeenCalledWith({ db, actor: childA }, { pageId: "page-a" });
    expect(listPages).toHaveBeenCalledWith({ db, actor: childA }, "book-a");
    expect(aiClientFor).toHaveBeenCalledWith(childA);
    // The call context comes from D1's scope and the page, and the input from the saved words.
    const request = run.mock.calls[0]?.[0] as { context: unknown; childInput: unknown };
    expect(request.context).toEqual({ ...scopeA, pageId: "page-a", feature: "story_coach" });
    expect(request.childInput).toEqual({ kind: "text", text: words });
  });

  it("at Full too, and for the family's parent in parent mode", async () => {
    currentParent.mockResolvedValue(parentA);
    getAiLevelForPage.mockResolvedValue({ aiLevel: "full", scope: { ...scopeA, childProfileId: null } });
    run.mockResolvedValue(answer("Who lives in the dark cave?"));
    expect(await askStoryCoachAction({ pageId: "page-a" })).toMatchObject({ ok: true, question: { text: "Who lives in the dark cave?" } });
    expect(aiClientFor).toHaveBeenCalledWith(parentA);
  });

  it("a story sentence never reaches the child: it is asked for again", async () => {
    currentChild.mockResolvedValue(childA);
    run.mockResolvedValueOnce(answer("The dragon found a golden key in the cave.")).mockResolvedValueOnce(answer("What is the dragon afraid of?"));
    expect(await askStoryCoachAction({ pageId: "page-a" })).toMatchObject({ ok: true, question: { text: "What is the dragon afraid of?" } });
    expect(run).toHaveBeenCalledTimes(2);
  });
});

describe("askStoryCoachAction: denied", () => {
  it("signed out gets nothing", async () => {
    expect(await askStoryCoachAction({ pageId: "page-a" })).toEqual({ ok: false, reason: "signed_out" });
    expect(getAiLevelForPage).not.toHaveBeenCalled();
  });

  it("AI level Off: no client, no call", async () => {
    currentChild.mockResolvedValue(childA);
    getAiLevelForPage.mockResolvedValue({ aiLevel: "off", scope: scopeA });
    expect(await askStoryCoachAction({ pageId: "page-a" })).toEqual({ ok: false, reason: "unavailable" });
    expect(aiClientFor).not.toHaveBeenCalled();
    expect(listPages).not.toHaveBeenCalled();
  });

  it("cross-family, a co-author, no ai_features consent: the generic refusal, logging only the error name", async () => {
    currentParent.mockResolvedValue(parentC);
    for (const reason of ["outside_family", "consent_required"] as const) {
      getAiLevelForPage.mockRejectedValueOnce(new AccessDeniedError(reason));
      expect(await askStoryCoachAction({ pageId: "page-a" })).toEqual({ ok: false, reason: "unavailable" });
    }
    expect(aiClientFor).not.toHaveBeenCalled();
    expect(log).toHaveBeenCalledWith("warn", "story_coach.failed", { error: "AccessDeniedError" });
  });

  it("the client's own refusals (AI level, no provider with signed terms, rate limit) come back generic", async () => {
    currentChild.mockResolvedValue(childA);
    for (const reason of ["ai_level_too_low", "provider_not_enabled", "rate_limited", "not_configured"] as const) {
      run.mockRejectedValueOnce(new AiRefusedError(reason));
      expect(await askStoryCoachAction({ pageId: "page-a" })).toEqual({ ok: false, reason: "unavailable" });
      expect(log).toHaveBeenCalledWith("warn", "story_coach.refused", { reason });
    }
    run.mockRejectedValueOnce(new AiProviderError(500));
    expect(await askStoryCoachAction({ pageId: "page-a" })).toEqual({ ok: false, reason: "unavailable" });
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
    expect(await askStoryCoachAction({ pageId: "page-a" })).toEqual({ ok: false, reason: "unavailable" });
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("a page with no words yet makes no call", async () => {
    currentChild.mockResolvedValue(childA);
    listPages.mockResolvedValue([{ ...pageA, text: "" }]);
    expect(await askStoryCoachAction({ pageId: "page-a" })).toEqual({ ok: false, reason: "needs_words" });
    expect(run).not.toHaveBeenCalled();
  });

  it("refuses bad input without reading the session: no page, free text, an actor or a level in the input", async () => {
    for (const input of [{}, { pageId: "" }, { pageId: "page-a", text: "write my story" }, { pageId: "page-a", actor: parentA }, { pageId: "page-a", aiLevel: "full" }, null, "page-a"]) {
      expect(await askStoryCoachAction(input)).toEqual({ ok: false, reason: "unavailable" });
    }
    expect(currentChild).not.toHaveBeenCalled();
    expect(getAiLevelForPage).not.toHaveBeenCalled();
  });
});
