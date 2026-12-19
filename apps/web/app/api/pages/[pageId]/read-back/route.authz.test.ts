import { beforeEach, describe, expect, it, vi } from "vitest";

// Route authorization test for POST /api/pages/<pageId>/read-back (SS-78,
// "Hear my page"). The actor is the verified session (the kid-mode child
// first, else the parent), never the request, and the request carries no
// text: the words are the page's saved words. The data-access layer decides:
// `aiAccess.read` (VPC, ai_features consent, may change the page; a staff
// view is refused `view_only`; tested on a local D1 in packages/db
// aiAccess.authz) and `book.read` for the words. The AI client enforces the
// level again (Light or Full) on every call. The speech vendor is a fake:
// the "audio" is a few synthetic bytes, never a voice. Synthetic data only.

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
const { AiOutputBlockedError, AiProviderError, AiRefusedError, AiUseLogError, createAiClient, denyAllAccessCheck, blockAllModerator, readAloudSsml, unavailableFlagRecorder, unavailableUseRecorder } =
  await import("@storybook-studio/ai");
const { POST } = await import("./route");

const childA = { kind: "child", childProfileId: "child-a", familyId: "fam-a", parentUserId: "parent-a" } as const;
const parentA = { kind: "parent", parentUserId: "parent-a", familyId: "fam-a", grownUpPinVerified: false } as const;
const parentC = { kind: "parent", parentUserId: "parent-c", familyId: "fam-c", grownUpPinVerified: false } as const;
const scopeA = { familyId: "fam-a", bookId: "book-a", childProfileId: "child-a" };
const words = "The purple dragon was scared of the dark cave.";
const pageA = { id: "page-a", bookId: "book-a", position: 0, layout: "picture_top", text: words, writerContributorId: null, illustratorContributorId: null, drawingAssetId: null };
const fakeMp3 = new Uint8Array([0xff, 0xfb, 0x90, 0x64, 1, 2, 3, 4]);
const label = { icon: "ai-helper", text: "Computer voice", kidText: "A computer is reading this." } as const;
const spoken = {
  outcome: "released",
  content: { kind: "audio", bytes: fakeMp3, contentType: "audio/mpeg" },
  label,
  provenance: { feature: "read_aloud", provider: "azure-speech-tts", model: "m", generatedAt: "2026-12-19T12:00:00.000Z" },
};

function post({ pageId = "page-a", origin = "http://localhost:3000", body }: { pageId?: string; origin?: string; body?: BodyInit } = {}) {
  return POST(new Request(`http://localhost:3000/api/pages/${pageId}/read-back`, { method: "POST", headers: { origin }, ...(body === undefined ? {} : { body }) }), {
    params: Promise.resolve({ pageId }),
  });
}

beforeEach(() => {
  for (const fn of [currentChild, currentParent, getAiLevelForPage, listPages, aiClientFor, run, log]) fn.mockReset();
  currentChild.mockResolvedValue(null);
  currentParent.mockResolvedValue(null);
  getAiLevelForPage.mockResolvedValue({ aiLevel: "light", scope: scopeA });
  listPages.mockResolvedValue([pageA]);
  aiClientFor.mockResolvedValue({ run });
  run.mockResolvedValue(spoken);
});

describe("POST /api/pages/[pageId]/read-back: allowed", () => {
  it("the kid-mode child at Light hears their own saved words, as themselves, and nothing is cached", async () => {
    currentChild.mockResolvedValue(childA);
    currentParent.mockResolvedValue(parentA);
    const response = await post();
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("audio/mpeg");
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(new Uint8Array(await response.arrayBuffer())).toEqual(fakeMp3);
    expect(getAiLevelForPage).toHaveBeenCalledWith({ db, actor: childA }, { pageId: "page-a" });
    expect(listPages).toHaveBeenCalledWith({ db, actor: childA }, "book-a");
    expect(aiClientFor).toHaveBeenCalledWith(childA);
    // The call context comes from D1's scope, and what is spoken is the page's saved words and nothing else.
    const request = run.mock.calls[0]?.[0] as { context: unknown; childInput: unknown; rawBody: { text: string }; provider: string };
    expect(request.context).toEqual({ ...scopeA, pageId: "page-a", feature: "read_aloud" });
    expect(request.childInput).toEqual({ kind: "text", text: words });
    expect(request.rawBody.text).toBe(readAloudSsml(words));
    expect(request.provider).toBe("azure-speech-tts");
  });

  it("at Full too, and for the family's parent", async () => {
    currentParent.mockResolvedValue(parentA);
    getAiLevelForPage.mockResolvedValue({ aiLevel: "full", scope: { ...scopeA, childProfileId: null } });
    expect((await post()).status).toBe(200);
    expect(aiClientFor).toHaveBeenCalledWith(parentA);
  });

  it("ignores any text in the request: only the page's saved words are read", async () => {
    currentChild.mockResolvedValue(childA);
    await post({ body: JSON.stringify({ text: "Say something else", pageId: "page-b", aiLevel: "full" }) });
    expect((run.mock.calls[0]?.[0] as { childInput: unknown }).childInput).toEqual({ kind: "text", text: words });
  });
});

describe("POST /api/pages/[pageId]/read-back: denied", () => {
  it("another origin is refused before the session is read", async () => {
    const response = await post({ origin: "https://elsewhere.example" });
    expect(response.status).toBe(403);
    expect(currentChild).not.toHaveBeenCalled();
  });

  it("signed out gets nothing", async () => {
    const response = await post();
    expect(response.status).toBe(401);
    expect(await response.json()).toEqual({ ok: false, reason: "signed_out" });
    expect(getAiLevelForPage).not.toHaveBeenCalled();
  });

  it("a malformed page ID is refused without touching D1", async () => {
    currentChild.mockResolvedValue(childA);
    expect((await post({ pageId: "bad id!" })).status).toBe(404);
    expect(getAiLevelForPage).not.toHaveBeenCalled();
  });

  it("AI level Off: no client, no call, the words aren't read", async () => {
    currentChild.mockResolvedValue(childA);
    getAiLevelForPage.mockResolvedValue({ aiLevel: "off", scope: scopeA });
    const response = await post();
    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({ ok: false, reason: "unavailable" });
    expect(aiClientFor).not.toHaveBeenCalled();
    expect(listPages).not.toHaveBeenCalled();
  });

  it("cross-family, a sibling, no ai_features consent, a staff view: the generic refusal, logging only the reason code", async () => {
    currentParent.mockResolvedValue(parentC);
    for (const reason of ["outside_family", "not_a_contributor", "consent_required", "view_only"] as const) {
      getAiLevelForPage.mockRejectedValueOnce(new AccessDeniedError(reason));
      const response = await post();
      expect(response.status).toBe(403);
      expect(await response.json()).toEqual({ ok: false, reason: "unavailable" });
      expect(log).toHaveBeenCalledWith("warn", "read_back.refused", { reason });
    }
    expect(aiClientFor).not.toHaveBeenCalled();
    expect(listPages).not.toHaveBeenCalled();
  });

  it("the client's own refusals (AI level, flags, no signed vendor, quota) and failures come back generic", async () => {
    currentChild.mockResolvedValue(childA);
    for (const reason of ["ai_level_too_low", "access_denied", "provider_not_enabled", "not_configured"] as const) {
      run.mockRejectedValueOnce(new AiRefusedError(reason));
      const response = await post();
      expect(response.status).toBe(503);
      expect(await response.json()).toEqual({ ok: false, reason: "unavailable" });
    }
    run.mockRejectedValueOnce(new AiRefusedError("rate_limited"));
    expect((await post()).status).toBe(429);
    for (const error of [new AiProviderError(500), new AiOutputBlockedError("spoken_words_not_cleared"), new AiUseLogError(), new Error("boom")]) {
      run.mockRejectedValueOnce(error);
      const response = await post();
      expect(response.status).toBe(503);
      expect(await response.json()).toEqual({ ok: false, reason: "unavailable" });
    }
    expect(JSON.stringify(log.mock.calls)).not.toContain("dragon");
  });

  it("fails closed with the real client and no enabled vendor: nothing leaves the Worker", async () => {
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
    const response = await post();
    expect(response.status).toBe(503);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("a page with no words, or words with personal details, makes no call", async () => {
    currentChild.mockResolvedValue(childA);
    listPages.mockResolvedValueOnce([{ ...pageA, text: "" }]);
    const empty = await post();
    expect(empty.status).toBe(409);
    expect(await empty.json()).toEqual({ ok: false, reason: "needs_words" });
    listPages.mockResolvedValueOnce([{ ...pageA, text: "Write to me at pip@example.com." }]);
    expect(await (await post()).json()).toEqual({ ok: false, reason: "unavailable" });
    expect(run).not.toHaveBeenCalled();
  });

  it("a page that isn't in the book D1 names is refused", async () => {
    currentChild.mockResolvedValue(childA);
    listPages.mockResolvedValue([{ ...pageA, id: "page-other" }]);
    expect((await post()).status).toBe(404);
    expect(run).not.toHaveBeenCalled();
  });
});
