import { beforeEach, describe, expect, it, vi } from "vitest";

// Authorization test for AI page ideas (SS-234). The actor is the verified
// session (the kid-mode child first, else the parent). The data-access layer
// decides who may ask and choose (`getPageIdeasSource`, `offerPageIdeas`,
// `choosePageIdeas`; tested on a local D1 in packages/db pageIdeas.authz) and
// the AI level (`aiAccess.read`). The AI client checks the level, flags and
// quota again. Synthetic data only.

const mocks = {
  currentChild: vi.fn(),
  currentParent: vi.fn(),
  getPageIdeasSource: vi.fn(),
  offerPageIdeas: vi.fn(),
  choosePageIdeas: vi.fn(),
  getAiLevelForPage: vi.fn(),
  getBook: vi.fn(),
  getStoryPlan: vi.fn(),
  aiClientFor: vi.fn(),
  aiHelperOpenFor: vi.fn(),
  aiDemoModeOn: vi.fn(),
  run: vi.fn(),
  log: vi.fn(),
};
const db = { synthetic: true };
vi.mock("@/lib/auth", () => ({ currentChild: () => mocks.currentChild(), currentParent: () => mocks.currentParent() }));
vi.mock("@/lib/bindings", () => ({ getBindings: async () => ({ db, appEnv: "local" }) }));
vi.mock("@/lib/log", () => ({ serverLog: { log: (...args: unknown[]) => mocks.log(...args) }, errorName: (e: unknown) => (e instanceof Error ? e.name : "unknown") }));
vi.mock("@/lib/ai/server", () => ({
  aiClientFor: (...args: unknown[]) => mocks.aiClientFor(...args),
  aiHelperOpenFor: (...args: unknown[]) => mocks.aiHelperOpenFor(...args),
  aiDemoModeOn: () => mocks.aiDemoModeOn(),
}));
vi.mock("@storybook-studio/db/access", async (original) => ({
  ...(await original<typeof import("@storybook-studio/db/access")>()),
  getPageIdeasSource: (...args: unknown[]) => mocks.getPageIdeasSource(...args),
  offerPageIdeas: (...args: unknown[]) => mocks.offerPageIdeas(...args),
  choosePageIdeas: (...args: unknown[]) => mocks.choosePageIdeas(...args),
  getAiLevelForPage: (...args: unknown[]) => mocks.getAiLevelForPage(...args),
  getBook: (...args: unknown[]) => mocks.getBook(...args),
  getStoryPlan: (...args: unknown[]) => mocks.getStoryPlan(...args),
}));

const { AccessDeniedError, InvalidInputError } = await import("@storybook-studio/db/access");
const { AiProviderError, AiRefusedError } = await import("@storybook-studio/ai");
const { askPageIdeasAction, choosePageIdeasAction, loadPageIdeasAction } = await import("./actions");

const childA = { kind: "child", childProfileId: "child-a", familyId: "fam-a", parentUserId: "parent-a" } as const;
const parentA = { kind: "parent", parentUserId: "parent-a", familyId: "fam-a", grownUpPinVerified: false } as const;
const parentC = { kind: "parent", parentUserId: "parent-c", familyId: "fam-c", grownUpPinVerified: false } as const;
const scope = { familyId: "fam-a", bookId: "book-a", childProfileId: "child-a" };
const typed = (text: string) => ({ kind: "typed", text }) as const;
const plan = {
  bookId: "book-a",
  structure: "junior_spine",
  answers: { hero: typed("Pip"), place: typed("a cave"), problem: typed("the fire is out"), ending: typed("cake") },
  pageCount: 12,
  pageIdeas: null,
  updatedAt: new Date(0),
} as const;
const source = { pageId: "page-1", familyId: "fam-a", plan, parentMode: false };
const lines = Array.from({ length: 12 }, (_, i) => `Pip walks past rock ${i + 1}. What is behind it?`);
const answer = {
  outcome: "released",
  content: { kind: "text", text: lines.map((line, i) => `${i + 1}. ${line}`).join("\n") },
  label: { icon: "ai-helper", text: "AI helper", kidText: "A computer helped with this." },
  provenance: { feature: "page_ideas", provider: "anthropic", model: "m", generatedAt: "2026-12-24T12:00:00.000Z" },
};
const offered = { offered: { id: "offer-1", ideas: lines }, chosen: null };
const unavailable = { ok: false, reason: "unavailable" };

beforeEach(() => {
  for (const fn of Object.values(mocks)) fn.mockReset();
  mocks.currentChild.mockResolvedValue(null);
  mocks.currentParent.mockResolvedValue(null);
  mocks.getPageIdeasSource.mockResolvedValue(source);
  mocks.getAiLevelForPage.mockResolvedValue({ aiLevel: "full", scope });
  mocks.offerPageIdeas.mockResolvedValue(offered);
  mocks.aiClientFor.mockResolvedValue({ run: mocks.run });
  mocks.run.mockResolvedValue(answer);
  mocks.aiHelperOpenFor.mockResolvedValue(true);
  mocks.aiDemoModeOn.mockResolvedValue(false);
  mocks.getBook.mockResolvedValue({ id: "book-a", familyId: "fam-a", mode: "kid" });
  mocks.getStoryPlan.mockResolvedValue(plan);
});

describe("askPageIdeasAction", () => {
  it("allowed: the kid-mode child, from the plan saved in D1; the ideas are kept as offered, not used", async () => {
    mocks.currentChild.mockResolvedValue(childA);
    mocks.currentParent.mockResolvedValue(parentA);
    expect(await askPageIdeasAction({ bookId: "book-a" })).toEqual({ ok: true, ...offered });
    expect(mocks.getPageIdeasSource).toHaveBeenCalledWith({ db, actor: childA }, { bookId: "book-a" });
    expect(mocks.aiClientFor).toHaveBeenCalledWith(childA);
    const request = mocks.run.mock.calls[0]?.[0] as { context: unknown; childInput: { text: string } };
    expect(request.context).toEqual({ ...scope, pageId: "page-1", feature: "page_ideas" });
    expect(request.childInput.text).toContain("the fire is out");
    expect(mocks.offerPageIdeas).toHaveBeenCalledWith({ db, actor: childA }, { bookId: "book-a", ideas: lines });
    expect(mocks.choosePageIdeas).not.toHaveBeenCalled();
  });

  it("allowed: the family's parent", async () => {
    mocks.currentParent.mockResolvedValue(parentA);
    expect(await askPageIdeasAction({ bookId: "book-a" })).toMatchObject({ ok: true });
  });

  it("denied: signed out, and any request naming more than the book", async () => {
    expect(await askPageIdeasAction({ bookId: "book-a" })).toEqual({ ok: false, reason: "signed_out" });
    mocks.currentParent.mockResolvedValue(parentA);
    for (const input of [{}, { bookId: "" }, { bookId: "book-a", ideas: lines }, { bookId: "book-a", aiLevel: "full" }, { bookId: "book-a", prompt: "write my book" }]) {
      expect(await askPageIdeasAction(input)).toEqual(unavailable);
    }
    expect(mocks.getPageIdeasSource).not.toHaveBeenCalled();
  });

  it("denied: cross-family, no consent, or no pages yet: the generic refusal, no AI call", async () => {
    mocks.currentParent.mockResolvedValue(parentC);
    for (const error of [new AccessDeniedError("outside_family"), new AccessDeniedError("consent_required"), new InvalidInputError("pages")]) {
      mocks.getPageIdeasSource.mockRejectedValueOnce(error);
      expect(await askPageIdeasAction({ bookId: "book-a" })).toEqual(unavailable);
    }
    expect(mocks.aiClientFor).not.toHaveBeenCalled();
  });

  it("denied: AI level Off or Light, or a page of another book: no AI call", async () => {
    mocks.currentChild.mockResolvedValue(childA);
    for (const level of [{ aiLevel: "off", scope }, { aiLevel: "light", scope }, { aiLevel: "full", scope: { ...scope, bookId: "book-b" } }]) {
      mocks.getAiLevelForPage.mockResolvedValueOnce(level);
      expect(await askPageIdeasAction({ bookId: "book-a" })).toEqual(unavailable);
    }
    expect(mocks.aiClientFor).not.toHaveBeenCalled();
  });

  it("no book from a prompt: a plan with hardly any answers makes no call", async () => {
    mocks.currentChild.mockResolvedValue(childA);
    mocks.getPageIdeasSource.mockResolvedValue({ ...source, plan: { ...plan, answers: { hero: typed("Pip") } } });
    expect(await askPageIdeasAction({ bookId: "book-a" })).toEqual({ ok: false, reason: "needs_plan" });
    mocks.getPageIdeasSource.mockResolvedValue({ ...source, plan: { ...plan, answers: { ...plan.answers, place: typed("call 555-123-4567") } } });
    expect(await askPageIdeasAction({ bookId: "book-a" })).toEqual({ ok: false, reason: "check_words" });
    expect(mocks.run).not.toHaveBeenCalled();
  });

  it("a refused, failed or unusable call stores nothing and logs no words", async () => {
    mocks.currentChild.mockResolvedValue(childA);
    mocks.run.mockRejectedValueOnce(new AiRefusedError("rate_limited"));
    expect(await askPageIdeasAction({ bookId: "book-a" })).toEqual(unavailable);
    mocks.run.mockRejectedValueOnce(new AiProviderError(500));
    expect(await askPageIdeasAction({ bookId: "book-a" })).toEqual(unavailable);
    mocks.run.mockResolvedValue({ ...answer, content: { kind: "text", text: "Once upon a time" } });
    expect(await askPageIdeasAction({ bookId: "book-a" })).toEqual({ ok: false, reason: "no_ideas" });
    expect(mocks.offerPageIdeas).not.toHaveBeenCalled();
    expect(JSON.stringify(mocks.log.mock.calls)).not.toMatch(/Pip|Once upon/);
  });
});

describe("choosePageIdeasAction", () => {
  it("allowed: the session's own answer, by the offer's ID only", async () => {
    mocks.currentChild.mockResolvedValue(childA);
    mocks.choosePageIdeas.mockResolvedValue({ offered: null, chosen: lines });
    expect(await choosePageIdeasAction({ bookId: "book-a", choice: "use", offerId: "offer-1" })).toEqual({ ok: true, offered: null, chosen: lines });
    expect(mocks.choosePageIdeas).toHaveBeenCalledWith({ db, actor: childA }, { bookId: "book-a", choice: "use", offerId: "offer-1" });
  });

  it("denied: signed out, cross-family, or ideas sent by the browser", async () => {
    expect(await choosePageIdeasAction({ bookId: "book-a", choice: "remove" })).toEqual({ ok: false, reason: "signed_out" });
    mocks.currentParent.mockResolvedValue(parentC);
    expect(await choosePageIdeasAction({ bookId: "book-a", choice: "use", offerId: "offer-1", ideas: lines })).toEqual(unavailable);
    expect(mocks.choosePageIdeas).not.toHaveBeenCalled();
    mocks.choosePageIdeas.mockRejectedValue(new AccessDeniedError("outside_family"));
    expect(await choosePageIdeasAction({ bookId: "book-a", choice: "remove" })).toEqual(unavailable);
  });
});

describe("loadPageIdeasAction", () => {
  const withIdeas = { ...plan, pageIdeas: { offered: { id: "offer-1", ideas: lines }, chosen: lines } };

  it("allowed: at Full with the helper on, someone who may ask gets the button and the label", async () => {
    mocks.currentChild.mockResolvedValue(childA);
    expect(await loadPageIdeasAction({ bookId: "book-a" })).toEqual({ label: { text: "AI helper", kidText: "A computer helped with this." }, canAsk: true, demo: false, offered: null, chosen: null });
    expect(mocks.aiHelperOpenFor).toHaveBeenCalledWith("page_ideas", "anthropic", "fam-a");
  });

  it("nothing at Light, with the helper off, without consent, before the pages exist, or signed out", async () => {
    expect(await loadPageIdeasAction({ bookId: "book-a" })).toBeNull();
    mocks.currentChild.mockResolvedValue(childA);
    mocks.getAiLevelForPage.mockResolvedValueOnce({ aiLevel: "light", scope });
    expect(await loadPageIdeasAction({ bookId: "book-a" })).toBeNull();
    mocks.aiHelperOpenFor.mockResolvedValueOnce(false);
    expect(await loadPageIdeasAction({ bookId: "book-a" })).toBeNull();
    mocks.getPageIdeasSource.mockRejectedValueOnce(new AccessDeniedError("consent_required"));
    expect(await loadPageIdeasAction({ bookId: "book-a" })).toBeNull();
    mocks.getStoryPlan.mockResolvedValueOnce({ ...plan, pageCount: null });
    expect(await loadPageIdeasAction({ bookId: "book-a" })).toBeNull();
  });

  it("denied: another family's book", async () => {
    mocks.currentParent.mockResolvedValue(parentC);
    mocks.getBook.mockRejectedValue(new AccessDeniedError("outside_family"));
    expect(await loadPageIdeasAction({ bookId: "book-a" })).toBeNull();
  });

  it("ideas in use stay when AI is turned off; ones still on offer don't", async () => {
    mocks.currentChild.mockResolvedValue(childA);
    mocks.getStoryPlan.mockResolvedValue(withIdeas);
    mocks.getAiLevelForPage.mockResolvedValue({ aiLevel: "off", scope });
    expect(await loadPageIdeasAction({ bookId: "book-a" })).toMatchObject({ canAsk: false, offered: null, chosen: lines });
  });
});
