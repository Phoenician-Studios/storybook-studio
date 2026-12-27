import { beforeEach, describe, expect, it, vi } from "vitest";

// Authorization test for story drafts (SS-238, SS-240). The actor is the
// verified session: the kid-mode child first, else the parent. The data-access layer decides who may ask and add
// (`getStoryDraftSource`, `addStoryDraftPage`, tested on a local D1 in
// packages/db storyDraft.authz) and the AI level (`aiAccess.read`). The AI
// client checks the level, flags and quota again. Synthetic data only.

const currentChild = vi.fn();
const currentParent = vi.fn();
const getStoryDraftSource = vi.fn();
const addStoryDraftPage = vi.fn();
const undoStoryDraftPage = vi.fn();
const getAiLevelForPage = vi.fn();
const getBook = vi.fn();
const aiClientFor = vi.fn();
const aiHelperOpenFor = vi.fn();
const run = vi.fn();
const log = vi.fn();
const db = { synthetic: true };
vi.mock("@/lib/auth", () => ({ currentChild: () => currentChild(), currentParent: () => currentParent() }));
vi.mock("@/lib/bindings", () => ({ getBindings: async () => ({ db, appEnv: "local" }) }));
vi.mock("@/lib/log", () => ({ serverLog: { log: (...args: unknown[]) => log(...args) }, errorName: (e: unknown) => (e instanceof Error ? e.name : "unknown") }));
vi.mock("@/lib/ai/server", () => ({
  aiClientFor: (...args: unknown[]) => aiClientFor(...args),
  aiHelperOpenFor: (...args: unknown[]) => aiHelperOpenFor(...args),
  aiDemoModeOn: async () => false,
}));
vi.mock("@storybook-studio/db/access", async (original) => ({
  ...(await original<typeof import("@storybook-studio/db/access")>()),
  getStoryDraftSource: (...args: unknown[]) => getStoryDraftSource(...args),
  addStoryDraftPage: (...args: unknown[]) => addStoryDraftPage(...args),
  undoStoryDraftPage: (...args: unknown[]) => undoStoryDraftPage(...args),
  getAiLevelForPage: (...args: unknown[]) => getAiLevelForPage(...args),
  getBook: (...args: unknown[]) => getBook(...args),
}));

const { AccessDeniedError, InvalidInputError } = await import("@storybook-studio/db/access");
const { AiProviderError, AiRefusedError } = await import("@storybook-studio/ai");
const { loadStoryDraftAction, undoStoryDraftAction, writeStoryDraftAction } = await import("./actions");

const childA = { kind: "child", childProfileId: "child-a", familyId: "fam-a", parentUserId: "parent-a" } as const;
const parentA = { kind: "parent", parentUserId: "parent-a", familyId: "fam-a", grownUpPinVerified: false } as const;
const scopeA = { familyId: "fam-a", bookId: "book-a2", childProfileId: null };
const label = { icon: "ai-helper", text: "AI helper", kidText: "A computer helped with this." } as const;
const shownLabel = { text: label.text, kidText: label.kidText };
const card = (id: string, text: string) => ({ id, text });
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
  pageIdeas: null,
};
const pages = Array.from({ length: 12 }, (_, i) => ({ id: `page-${i + 1}`, text: i === 0 ? "Olo yawned." : "" }));
const source = { scope: scopeA, parentMode: true, pageId: "page-1", plan, pages };
const unavailable = { ok: false, reason: "unavailable" };
const words = (n: number) => `Olo hooted at star ${"abcdefghijkl"[n - 1]}.`;
const draftText = pages.slice(1).map((_, i) => `P${i + 2}: ${i + 2 === 5 ? "**bad**" : words(i + 2)}`).join("\n");

const answer = (text: string) => ({ outcome: "released", content: { kind: "text", text }, label, provenance: { feature: "story_draft", provider: "anthropic", model: "m", generatedAt: "2026-12-26T12:00:00.000Z" } });

beforeEach(() => {
  for (const fn of [currentChild, currentParent, getStoryDraftSource, addStoryDraftPage, undoStoryDraftPage, getAiLevelForPage, getBook, aiClientFor, aiHelperOpenFor, run, log]) fn.mockReset();
  currentChild.mockResolvedValue(null);
  currentParent.mockResolvedValue(parentA);
  getStoryDraftSource.mockResolvedValue(source);
  addStoryDraftPage.mockResolvedValue({ added: true });
  getAiLevelForPage.mockResolvedValue({ aiLevel: "full", scope: scopeA });
  getBook.mockResolvedValue({ familyId: "fam-a" });
  aiHelperOpenFor.mockResolvedValue(true);
  aiClientFor.mockResolvedValue({ run });
  run.mockResolvedValue(answer(draftText));
});

describe("writeStoryDraftAction", () => {
  it("the family's parent gets first words on every empty page, from their saved plan (SS-247)", async () => {
    const result = await writeStoryDraftAction({ bookId: "book-a2" });
    expect(result).toMatchObject({ ok: true, missing: [5] });
    expect(result.ok && result.filled.map((p) => p.number)).toEqual([2, 3, 4, 6, 7, 8, 9, 10, 11, 12]);
    expect(result.ok && result.filled[0]).toEqual({ pageId: "page-2", number: 2, words: words(2) });
    expect(getStoryDraftSource).toHaveBeenCalledWith({ db, actor: parentA }, { bookId: "book-a2" });
    const request = run.mock.calls[0]?.[0] as { context: unknown; childInput: { text: string } };
    expect(request.context).toEqual({ ...scopeA, pageId: "page-1", feature: "story_draft" });
    for (const own of ["Olo is awake", "Olo snores", "Olo yawned."]) expect(request.childInput.text).toContain(own);
    // Each page is saved as the parent; the page with their own words never is.
    expect(addStoryDraftPage).toHaveBeenCalledTimes(10);
    expect(addStoryDraftPage).toHaveBeenCalledWith({ db, actor: parentA }, { pageId: "page-2", text: words(2) });
    expect(addStoryDraftPage.mock.calls.map(([, input]) => (input as { pageId: string }).pageId)).not.toContain("page-1");
  });

  it("a page that got words meanwhile keeps them; one that can't be saved is named; none saved is a failure (SS-247)", async () => {
    addStoryDraftPage.mockResolvedValueOnce({ added: false }).mockRejectedValueOnce(new InvalidInputError("text"));
    const result = await writeStoryDraftAction({ bookId: "book-a2" });
    expect(result.ok && result.filled.map((p) => p.number)).toEqual([4, 6, 7, 8, 9, 10, 11, 12]);
    expect(result).toMatchObject({ ok: true, missing: [3, 5] });
    addStoryDraftPage.mockRejectedValue(new AccessDeniedError("consent_required"));
    expect(await writeStoryDraftAction({ bookId: "book-a2" })).toEqual(unavailable);
    expect(JSON.stringify(log.mock.calls)).not.toContain("Olo");
  });

  it("in kid mode, the child asks as themselves, and the call lands on them (SS-240)", async () => {
    const scope = { ...scopeA, childProfileId: "child-a" };
    const answers = { character: plan.answers.character, setting: plan.answers.setting, storyTypes: [], board: plan.answers.board };
    currentChild.mockResolvedValue(childA);
    getStoryDraftSource.mockResolvedValue({ ...source, parentMode: false, scope, plan: { ...plan, structure: "explorer_board", answers } });
    getAiLevelForPage.mockResolvedValue({ aiLevel: "full", scope });
    expect(await writeStoryDraftAction({ bookId: "book-a2" })).toMatchObject({ ok: true });
    expect(getStoryDraftSource).toHaveBeenCalledWith({ db, actor: childA }, { bookId: "book-a2" });
    expect(aiClientFor).toHaveBeenCalledWith(childA);
    expect(addStoryDraftPage).toHaveBeenCalledWith({ db, actor: childA }, { pageId: "page-2", text: words(2) });
    expect((run.mock.calls[0]?.[0] as { context: unknown }).context).toEqual({ ...scope, pageId: "page-1", feature: "story_draft" });
  });

  it("signed out: refused before anything is read", async () => {
    currentParent.mockResolvedValue(null);
    expect(await writeStoryDraftAction({ bookId: "book-a2" })).toEqual({ ok: false, reason: "signed_out" });
    expect(getStoryDraftSource).not.toHaveBeenCalled();
  });

  it("cross-family, no consent, no planned pages, below Full, or another child in the scope: no AI call", async () => {
    for (const error of [new AccessDeniedError("outside_family"), new AccessDeniedError("consent_required"), new InvalidInputError("pages")]) {
      getStoryDraftSource.mockRejectedValueOnce(error);
      expect(await writeStoryDraftAction({ bookId: "book-a2" })).toEqual(unavailable);
    }
    for (const read of [{ aiLevel: "light", scope: scopeA }, { aiLevel: "off", scope: scopeA }, { aiLevel: "full", scope: { ...scopeA, childProfileId: "child-a" } }]) {
      getAiLevelForPage.mockResolvedValueOnce(read);
      expect(await writeStoryDraftAction({ bookId: "book-a2" })).toEqual(unavailable);
    }
    expect(aiClientFor).not.toHaveBeenCalled();
    expect(addStoryDraftPage).not.toHaveBeenCalled();
  });

  it("the true reason when there is nothing to draft from or for; failures log no words", async () => {
    getStoryDraftSource.mockResolvedValueOnce({ ...source, pages: pages.map((p) => ({ ...p, text: "Olo sat." })) });
    expect(await writeStoryDraftAction({ bookId: "book-a2" })).toEqual({ ok: false, reason: "all_written" });
    getStoryDraftSource.mockResolvedValueOnce({ ...source, plan: { ...plan, answers: { ...plan.answers, board: { ...plan.answers.board, end: [] } } } });
    expect(await writeStoryDraftAction({ bookId: "book-a2" })).toEqual({ ok: false, reason: "needs_plan" });
    run.mockResolvedValue(answer("Olo flew."));
    expect(await writeStoryDraftAction({ bookId: "book-a2" })).toEqual({ ok: false, reason: "no_draft" });
    for (const error of [new AiRefusedError("provider_not_enabled"), new AiProviderError(500)]) {
      run.mockRejectedValueOnce(error);
      expect(await writeStoryDraftAction({ bookId: "book-a2" })).toEqual(unavailable);
    }
    expect(JSON.stringify(log.mock.calls)).not.toContain("Olo");
  });

  it("refuses a prompt or a level from the browser", async () => {
    for (const raw of [{}, { bookId: "book-a2", prompt: "dragons" }, { bookId: "book-a2", aiLevel: "full" }, null]) expect(await writeStoryDraftAction(raw)).toEqual(unavailable);
    expect(currentParent).not.toHaveBeenCalled();
  });
});

describe("undoStoryDraftAction (SS-248)", () => {
  it("allowed: the kid-mode child as themselves, else the parent; no AI is asked", async () => {
    expect(await undoStoryDraftAction({ pageId: "page-2" })).toEqual({ ok: true });
    expect(undoStoryDraftPage).toHaveBeenLastCalledWith({ db, actor: parentA }, { pageId: "page-2" });
    currentChild.mockResolvedValue(childA);
    expect(await undoStoryDraftAction({ pageId: "page-2" })).toEqual({ ok: true });
    expect(undoStoryDraftPage).toHaveBeenLastCalledWith({ db, actor: childA }, { pageId: "page-2" });
    expect(aiClientFor).not.toHaveBeenCalled();
  });

  it("denied or nothing to undo: a plain refusal, logged by error name; other errors aren't swallowed", async () => {
    for (const error of [new AccessDeniedError("outside_family"), new InvalidInputError("draft")]) {
      undoStoryDraftPage.mockRejectedValueOnce(error);
      expect(await undoStoryDraftAction({ pageId: "page-2" })).toEqual({ ok: false });
      expect(log).toHaveBeenLastCalledWith("warn", "story_draft.undo_refused", { error: error.name });
    }
    undoStoryDraftPage.mockRejectedValueOnce(new Error("D1 down"));
    await expect(undoStoryDraftAction({ pageId: "page-2" })).rejects.toThrow("D1 down");
  });

  it("signed out or bad input reaches nothing", async () => {
    for (const raw of [{}, { pageId: "" }, { pageId: "page-2", text: "x" }, null]) expect(await undoStoryDraftAction(raw)).toEqual({ ok: false });
    currentParent.mockResolvedValue(null);
    expect(await undoStoryDraftAction({ pageId: "page-2" })).toEqual({ ok: false });
    expect(undoStoryDraftPage).not.toHaveBeenCalled();
  });
});

describe("loadStoryDraftAction: whether it is offered", () => {
  it("offers it to the kid-mode child, or else the parent, at Full with an empty page", async () => {
    expect(await loadStoryDraftAction({ bookId: "book-a2" })).toEqual({ label: shownLabel, demo: false });
    currentChild.mockResolvedValue(childA);
    expect(await loadStoryDraftAction({ bookId: "book-a2" })).toEqual({ label: shownLabel, demo: false });
    expect(getStoryDraftSource).toHaveBeenLastCalledWith({ db, actor: childA }, { bookId: "book-a2" });
  });

  it("not signed out, switched off, below Full, with every page written, or when denied", async () => {
    currentParent.mockResolvedValueOnce(null);
    expect(await loadStoryDraftAction({ bookId: "book-a2" })).toBeNull();
    expect(getBook).not.toHaveBeenCalled();
    aiHelperOpenFor.mockResolvedValueOnce(false);
    expect(await loadStoryDraftAction({ bookId: "book-a2" })).toBeNull();
    getAiLevelForPage.mockResolvedValueOnce({ aiLevel: "light", scope: scopeA });
    expect(await loadStoryDraftAction({ bookId: "book-a2" })).toBeNull();
    getStoryDraftSource.mockResolvedValueOnce({ ...source, pages: pages.map((p) => ({ ...p, text: "Olo sat." })) });
    expect(await loadStoryDraftAction({ bookId: "book-a2" })).toBeNull();
    getStoryDraftSource.mockRejectedValueOnce(new InvalidInputError("pages"));
    expect(await loadStoryDraftAction({ bookId: "book-a2" })).toBeNull();
    getBook.mockRejectedValueOnce(new AccessDeniedError("outside_family"));
    expect(await loadStoryDraftAction({ bookId: "book-a2" })).toBeNull();
  });
});
