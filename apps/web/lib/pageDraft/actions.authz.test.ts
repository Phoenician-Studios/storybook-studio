import { beforeEach, describe, expect, it, vi } from "vitest";

// Authorization test for page drafts (SS-235, SS-240). The actor is the
// verified session: the kid-mode child first, else the parent. The
// data-access layer decides who may ask and keep (`getPageDraftSource`,
// `keepPageVersion`, `recordDraftKept`, tested on a local D1 in packages/db)
// and the AI level (`aiAccess.read`). The AI client checks the level, flags
// and quota again. Synthetic data only.

const currentChild = vi.fn();
const currentParent = vi.fn();
const getPageDraftSource = vi.fn();
const getAiLevelForPage = vi.fn();
const keepPageVersion = vi.fn();
const recordDraftKept = vi.fn();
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
  getPageDraftSource: (...args: unknown[]) => getPageDraftSource(...args),
  getAiLevelForPage: (...args: unknown[]) => getAiLevelForPage(...args),
  keepPageVersion: (...args: unknown[]) => keepPageVersion(...args),
  recordDraftKept: (...args: unknown[]) => recordDraftKept(...args),
}));

const { AccessDeniedError, InvalidInputError } = await import("@storybook-studio/db/access");
const { AiProviderError, AiRefusedError } = await import("@storybook-studio/ai");
const { askPageDraftAction, keepPageDraftAction } = await import("./actions");

const childA = { kind: "child", childProfileId: "child-a", familyId: "fam-a", parentUserId: "parent-a" } as const;
const parentA = { kind: "parent", parentUserId: "parent-a", familyId: "fam-a", grownUpPinVerified: false } as const;
const scopeA = { familyId: "fam-a", bookId: "book-a2", childProfileId: null };
const label = { icon: "ai-helper", text: "AI helper", kidText: "A computer helped with this." } as const;
const card = (id: string, text: string) => ({ id, text });
const chosen = Array.from({ length: 12 }, (_, i) => (i === 1 ? "Olo counts the stars. How many?" : null));
const plan = {
  structure: "parent_board",
  pageCount: 12,
  answers: {
    template: null,
    character: { name: "Olo", traits: "", wants: "" },
    setting: { place: "a tall tree", when: "" },
    storyTypes: [],
    board: { beginning: [card("a", "Olo is awake")], middle: [card("b", "Olo asks the moon")], end: [card("c", "Olo snores")] },
  },
  pageIdeas: { offered: chosen, chosen },
};
const source = { scope: scopeA, parentMode: true, pageId: "page-p", position: 1, text: "Olo yawned.", previousText: "The tree was tall.", plan };
const unavailable = { ok: false, reason: "unavailable" };

function answer(text: string) {
  return { outcome: "released", content: { kind: "text", text }, label, provenance: { feature: "page_draft", provider: "anthropic", model: "m", generatedAt: "2026-12-24T12:00:00.000Z" } };
}

beforeEach(() => {
  for (const fn of [currentChild, currentParent, getPageDraftSource, getAiLevelForPage, keepPageVersion, recordDraftKept, aiClientFor, run, log]) fn.mockReset();
  currentChild.mockResolvedValue(null);
  currentParent.mockResolvedValue(parentA);
  getPageDraftSource.mockResolvedValue(source);
  getAiLevelForPage.mockResolvedValue({ aiLevel: "full", scope: scopeA });
  aiClientFor.mockResolvedValue({ run });
  run.mockResolvedValue(answer("He counted one star. He counted two."));
});

describe("askPageDraftAction: allowed", () => {
  it("the family's parent gets a labelled draft of one page, from their own saved plan, never applied", async () => {
    expect(await askPageDraftAction({ pageId: "page-p" })).toEqual({ ok: true, draft: "He counted one star. He counted two.", label: { text: "AI helper", kidText: "A computer helped with this." } });
    expect(getPageDraftSource).toHaveBeenCalledWith({ db, actor: parentA }, { pageId: "page-p" });
    expect(getAiLevelForPage).toHaveBeenCalledWith({ db, actor: parentA }, { pageId: "page-p" });
    expect(aiClientFor).toHaveBeenCalledWith(parentA);
    expect(run).toHaveBeenCalledTimes(1);
    const request = run.mock.calls[0]?.[0] as { context: unknown; childInput: { text: string }; body: unknown };
    expect(request.context).toEqual({ ...scopeA, pageId: "page-p", feature: "page_draft" });
    for (const words of ["Olo is awake", "Olo asks the moon", "Olo counts the stars", "Olo yawned.", "The tree was tall."]) expect(request.childInput.text).toContain(words);
    expect(JSON.stringify(request.body)).toContain("Write the draft for page 2 only.");
  });
});

describe("askPageDraftAction: a child's book (SS-240)", () => {
  const scopeKid = { ...scopeA, bookId: "book-k", childProfileId: "child-a" };
  const answers = { character: plan.answers.character, setting: plan.answers.setting, storyTypes: [], board: plan.answers.board };
  const kidSource = { ...source, parentMode: false, scope: scopeKid, plan: { ...plan, structure: "explorer_board", answers } };

  it("the kid-mode child asks as themselves, never as the parent, and the call lands on them", async () => {
    currentChild.mockResolvedValue(childA);
    getPageDraftSource.mockResolvedValue(kidSource);
    getAiLevelForPage.mockResolvedValue({ aiLevel: "full", scope: scopeKid });
    expect(await askPageDraftAction({ pageId: "page-p" })).toMatchObject({ ok: true });
    expect(getPageDraftSource).toHaveBeenCalledWith({ db, actor: childA }, { pageId: "page-p" });
    expect(aiClientFor).toHaveBeenCalledWith(childA);
    expect((run.mock.calls[0]?.[0] as { context: unknown }).context).toEqual({ ...scopeKid, pageId: "page-p", feature: "page_draft" });
  });

  it("personal details in a child's words: a gentler reason, no call", async () => {
    currentChild.mockResolvedValue(childA);
    getPageDraftSource.mockResolvedValue({ ...kidSource, text: "Call 555-123-4567." });
    getAiLevelForPage.mockResolvedValue({ aiLevel: "full", scope: scopeKid });
    expect(await askPageDraftAction({ pageId: "page-p" })).toEqual({ ok: false, reason: "check_words" });
    expect(run).not.toHaveBeenCalled();
  });
});

describe("keepPageDraftAction", () => {
  it("logs the draft as kept, for the session's child or else the parent", async () => {
    expect(await keepPageDraftAction({ pageId: "page-p", rewrite: false })).toEqual({ ok: true });
    expect(recordDraftKept).toHaveBeenLastCalledWith({ db, actor: parentA }, { pageId: "page-p" });
    currentChild.mockResolvedValue(childA);
    expect(await keepPageDraftAction({ pageId: "page-p" })).toEqual({ ok: true });
    expect(recordDraftKept).toHaveBeenLastCalledWith({ db, actor: childA }, { pageId: "page-p" });
    expect(keepPageVersion).not.toHaveBeenCalled();
  });

  it("saves the words a new version replaces before it logs; when that is refused, nothing is logged", async () => {
    expect(await keepPageDraftAction({ pageId: "page-p", rewrite: true })).toEqual({ ok: true });
    expect(keepPageVersion).toHaveBeenCalledWith({ db, actor: parentA }, "page-p");
    expect(keepPageVersion.mock.invocationCallOrder[0]).toBeLessThan(recordDraftKept.mock.invocationCallOrder[0] ?? 0);
    recordDraftKept.mockClear();
    keepPageVersion.mockRejectedValueOnce(new AccessDeniedError("outside_family"));
    expect(await keepPageDraftAction({ pageId: "page-p", rewrite: true })).toEqual({ ok: false });
    expect(recordDraftKept).not.toHaveBeenCalled();
  });

  it("refuses signed out, a page nothing was drafted for, a denial and bad input", async () => {
    for (const error of [new AccessDeniedError("outside_family"), new InvalidInputError("page_draft")]) {
      recordDraftKept.mockRejectedValueOnce(error);
      expect(await keepPageDraftAction({ pageId: "page-p" })).toEqual({ ok: false });
    }
    recordDraftKept.mockClear();
    currentParent.mockResolvedValue(null);
    expect(await keepPageDraftAction({ pageId: "page-p" })).toEqual({ ok: false });
    for (const raw of [{}, { pageId: "" }, { pageId: "page-p", model: "x" }, null]) expect(await keepPageDraftAction(raw)).toEqual({ ok: false });
    expect(recordDraftKept).not.toHaveBeenCalled();
  });
});

describe("askPageDraftAction: a new version (SS-238)", () => {
  it("asks for words to take the place of the page's own", async () => {
    expect(await askPageDraftAction({ pageId: "page-p", rewrite: true })).toMatchObject({ ok: true });
    expect(JSON.stringify((run.mock.calls[0]?.[0] as { body: unknown }).body)).toContain("Write a new version of page 2 only");
  });
});

describe("askPageDraftAction: denied", () => {
  it("signed out, before anything is read", async () => {
    currentParent.mockResolvedValue(null);
    expect(await askPageDraftAction({ pageId: "page-p" })).toEqual({ ok: false, reason: "signed_out" });
    expect(getPageDraftSource).not.toHaveBeenCalled();
    expect(aiClientFor).not.toHaveBeenCalled();
  });

  it("cross-family, a co-author, no consent, or no plan: the generic refusal, no AI call", async () => {
    for (const error of [
      new AccessDeniedError("outside_family"),
      new AccessDeniedError("co_author_not_allowed"),
      new AccessDeniedError("consent_required"),
      new InvalidInputError("pages"),
    ]) {
      getPageDraftSource.mockRejectedValueOnce(error);
      expect(await askPageDraftAction({ pageId: "page-p" })).toEqual(unavailable);
    }
    expect(aiClientFor).not.toHaveBeenCalled();
  });

  it("below AI level Full, or a scope for another child than the one asking: no client, no call", async () => {
    for (const read of [
      { aiLevel: "off", scope: scopeA },
      { aiLevel: "light", scope: scopeA },
      { aiLevel: "full", scope: { ...scopeA, childProfileId: "child-a" } },
    ]) {
      getAiLevelForPage.mockResolvedValueOnce(read);
      expect(await askPageDraftAction({ pageId: "page-p" })).toEqual(unavailable);
    }
    expect(aiClientFor).not.toHaveBeenCalled();
  });

  it("too thin a plan, or personal details in the words: the true reason, no call", async () => {
    getPageDraftSource.mockResolvedValueOnce({ ...source, plan: { ...plan, pageIdeas: null, answers: { ...plan.answers, board: { ...plan.answers.board, end: [] } } } });
    expect(await askPageDraftAction({ pageId: "page-p" })).toEqual({ ok: false, reason: "needs_plan" });
    getPageDraftSource.mockResolvedValueOnce({ ...source, text: "Call 555-123-4567." });
    expect(await askPageDraftAction({ pageId: "page-p" })).toEqual({ ok: false, reason: "personal_details" });
    expect(run).not.toHaveBeenCalled();
  });

  it("no usable answer, and the client's refusals and failures: nothing shown, no words logged", async () => {
    run.mockResolvedValue(answer("Page 3: Olo flew."));
    expect(await askPageDraftAction({ pageId: "page-p" })).toEqual({ ok: false, reason: "no_draft" });
    run.mockRejectedValueOnce(new AiRefusedError("provider_not_enabled"));
    expect(await askPageDraftAction({ pageId: "page-p" })).toEqual(unavailable);
    run.mockRejectedValueOnce(new AiProviderError(500));
    expect(await askPageDraftAction({ pageId: "page-p" })).toEqual(unavailable);
    expect(JSON.stringify(log.mock.calls)).not.toContain("Olo");
  });

  it("refuses bad input without reading the session: no page, a prompt, a level, many pages", async () => {
    for (const input of [{}, { pageId: "" }, { pageId: "page-p", prompt: "a book about dragons" }, { pageId: "page-p", aiLevel: "full" }, { pageId: "page-p", rewrite: "a book" }, { pageId: ["page-p", "page-q"] }, null, "page-p"]) {
      expect(await askPageDraftAction(input)).toEqual(unavailable);
    }
    expect(currentParent).not.toHaveBeenCalled();
  });
});
