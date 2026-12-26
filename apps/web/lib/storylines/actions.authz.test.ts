import { beforeEach, describe, expect, it, vi } from "vitest";

// Authorization test for AI storylines (SS-239). The actor is the verified
// session (the kid-mode child first, else the parent). The data-access layer
// decides who may ask and which AI level applies (`getStorylinesSource`;
// tested on a local D1 in packages/db storylines.authz). The AI client checks
// the level, flags and quota again. Synthetic data only.

const mocks = {
  currentChild: vi.fn(),
  currentParent: vi.fn(),
  getStorylinesSource: vi.fn(),
  aiClientFor: vi.fn(),
  run: vi.fn(),
  log: vi.fn(),
};
const db = { synthetic: true };
vi.mock("@/lib/auth", () => ({ currentChild: () => mocks.currentChild(), currentParent: () => mocks.currentParent() }));
vi.mock("@/lib/bindings", () => ({ getBindings: async () => ({ db, appEnv: "local" }) }));
vi.mock("@/lib/log", () => ({ serverLog: { log: (...args: unknown[]) => mocks.log(...args) }, errorName: (e: unknown) => (e instanceof Error ? e.name : "unknown") }));
vi.mock("@/lib/ai/server", () => ({ aiClientFor: (...args: unknown[]) => mocks.aiClientFor(...args) }));
vi.mock("@storybook-studio/db/access", async (original) => ({
  ...(await original<typeof import("@storybook-studio/db/access")>()),
  getStorylinesSource: (...args: unknown[]) => mocks.getStorylinesSource(...args),
}));

const { AccessDeniedError } = await import("@storybook-studio/db/access");
const { AiProviderError, AiRefusedError } = await import("@storybook-studio/ai");
const { askStorylinesAction } = await import("./actions");

const childA = { kind: "child", childProfileId: "child-a", familyId: "fam-a", parentUserId: "parent-a" } as const;
const parentA = { kind: "parent", parentUserId: "parent-a", familyId: "fam-a", grownUpPinVerified: false } as const;
const parentC = { kind: "parent", parentUserId: "parent-c", familyId: "fam-c", grownUpPinVerified: false } as const;
const scope = { familyId: "fam-a", bookId: "book-a", childProfileId: "child-a" };
const answers = { character: { name: "Pip", traits: "", wants: "" }, setting: { place: "a cave", when: "" }, storyTypes: ["funny"], board: { beginning: [], middle: [], end: [] } };
const plan = { bookId: "book-a", structure: "explorer_board", answers, pageCount: 12, pageIdeas: null, updatedAt: new Date(0) } as const;
const source = { aiLevel: "full", scope, pageId: "page-1", plan, parentMode: false };
const story = (thing: string) =>
  [`Storyline: The ${thing}`, `Beginning: Pip finds a ${thing}.`, `Middle: The ${thing} is stuck.`, `Middle: Pip pulls the ${thing}.`, `Middle: The ${thing} pops out.`, `End: Pip naps on the ${thing}.`].join("\n");
const answer = {
  outcome: "released",
  content: { kind: "text", text: [story("bell"), story("boot"), story("drum")].join("\n") },
  label: { icon: "ai-helper", text: "AI helper", kidText: "A computer helped with this." },
  provenance: { feature: "storylines", provider: "anthropic", model: "m", generatedAt: "2026-12-26T12:00:00.000Z" },
};
const unavailable = { ok: false, reason: "unavailable" };

beforeEach(() => {
  for (const fn of Object.values(mocks)) fn.mockReset();
  mocks.currentChild.mockResolvedValue(null);
  mocks.currentParent.mockResolvedValue(null);
  mocks.getStorylinesSource.mockResolvedValue(source);
  mocks.aiClientFor.mockResolvedValue({ run: mocks.run });
  mocks.run.mockResolvedValue(answer);
});

describe("askStorylinesAction", () => {
  it("allowed: the kid-mode child, from the plan saved in D1", async () => {
    mocks.currentChild.mockResolvedValue(childA);
    mocks.currentParent.mockResolvedValue(parentA);
    const result = await askStorylinesAction({ bookId: "book-a" });
    expect(result.ok && result.storylines.map((s) => s.title)).toEqual(["The bell", "The boot", "The drum"]);
    expect(mocks.getStorylinesSource).toHaveBeenCalledWith({ db, actor: childA }, { bookId: "book-a" });
    expect(mocks.aiClientFor).toHaveBeenCalledWith(childA);
    const request = mocks.run.mock.calls[0]?.[0] as { context: unknown; childInput: { text: string } };
    expect(request.context).toEqual({ ...scope, pageId: "page-1", feature: "storylines" });
    expect(request.childInput.text).toBe("Pip\na cave");
  });

  it("allowed: the family's parent", async () => {
    mocks.currentParent.mockResolvedValue(parentA);
    expect(await askStorylinesAction({ bookId: "book-a" })).toMatchObject({ ok: true });
  });

  it("denied: signed out, and any request naming more than the book", async () => {
    expect(await askStorylinesAction({ bookId: "book-a" })).toEqual({ ok: false, reason: "signed_out" });
    mocks.currentParent.mockResolvedValue(parentA);
    for (const input of [{}, { bookId: "" }, { bookId: "book-a", plan: answers }, { bookId: "book-a", aiLevel: "full" }, { bookId: "book-a", prompt: "write my book" }]) {
      expect(await askStorylinesAction(input)).toEqual(unavailable);
    }
    expect(mocks.getStorylinesSource).not.toHaveBeenCalled();
  });

  it("denied: cross-family or no consent: the generic refusal, no AI call", async () => {
    mocks.currentParent.mockResolvedValue(parentC);
    for (const error of [new AccessDeniedError("outside_family"), new AccessDeniedError("consent_required")]) {
      mocks.getStorylinesSource.mockRejectedValueOnce(error);
      expect(await askStorylinesAction({ bookId: "book-a" })).toEqual(unavailable);
    }
    expect(mocks.aiClientFor).not.toHaveBeenCalled();
  });

  it("denied: AI level Off or Light, no pages yet, another book's page, or a Junior plan: no AI call", async () => {
    mocks.currentChild.mockResolvedValue(childA);
    const junior = { ...plan, structure: "junior_spine", answers: {} };
    for (const change of [{ aiLevel: "off" }, { aiLevel: "light" }, { pageId: null }, { scope: { ...scope, bookId: "book-b" } }, { plan: junior }]) {
      mocks.getStorylinesSource.mockResolvedValueOnce({ ...source, ...change });
      expect(await askStorylinesAction({ bookId: "book-a" })).toEqual(unavailable);
    }
    expect(mocks.aiClientFor).not.toHaveBeenCalled();
  });

  it("no story from nothing, and no call with personal details", async () => {
    mocks.currentChild.mockResolvedValue(childA);
    const withAnswers = (change: object) => ({ ...source, plan: { ...plan, answers: { ...answers, ...change } } });
    for (const thin of [{ ...source, plan: null }, withAnswers({ storyTypes: [] }), withAnswers({ setting: { place: " ", when: "" } })]) {
      mocks.getStorylinesSource.mockResolvedValueOnce(thin);
      expect(await askStorylinesAction({ bookId: "book-a" })).toEqual({ ok: false, reason: "needs_basics" });
    }
    mocks.getStorylinesSource.mockResolvedValueOnce(withAnswers({ setting: { place: "call 555-123-4567", when: "" } }));
    expect(await askStorylinesAction({ bookId: "book-a" })).toEqual({ ok: false, reason: "check_words" });
    expect(mocks.run).not.toHaveBeenCalled();
  });

  it("a refused, failed or unusable call gives a fixed reason and logs no words", async () => {
    mocks.currentChild.mockResolvedValue(childA);
    mocks.run.mockRejectedValueOnce(new AiRefusedError("rate_limited"));
    expect(await askStorylinesAction({ bookId: "book-a" })).toEqual(unavailable);
    mocks.run.mockRejectedValueOnce(new AiProviderError(500));
    expect(await askStorylinesAction({ bookId: "book-a" })).toEqual(unavailable);
    mocks.run.mockResolvedValue({ ...answer, content: { kind: "text", text: "Once upon a time" } });
    expect(await askStorylinesAction({ bookId: "book-a" })).toEqual({ ok: false, reason: "none" });
    expect(JSON.stringify(mocks.log.mock.calls)).not.toMatch(/Pip|Once upon/);
  });
});
