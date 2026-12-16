import { beforeEach, describe, expect, it, vi } from "vitest";

// Authorization test for the suggestion server actions (SS-90). The actor is
// the verified session (the kid-mode child first, else the parent), never the
// form; the data-access layer checks `suggestion.create` / `suggestion.decide`
// (tested against a local D1 in packages/db suggestions.authz). Synthetic data only.

const currentChild = vi.fn();
const currentParent = vi.fn();
const createSuggestion = vi.fn();
const decideSuggestion = vi.fn();
const log = vi.fn();
const db = { synthetic: true };
vi.mock("@/lib/auth", () => ({ currentChild: () => currentChild(), currentParent: () => currentParent() }));
vi.mock("@/lib/bindings", () => ({ getBindings: async () => ({ db, appEnv: "local" }) }));
vi.mock("@/lib/log", () => ({ serverLog: { log: (...args: unknown[]) => log(...args) }, errorName: (e: unknown) => (e instanceof Error ? e.name : "unknown") }));
vi.mock("@storybook-studio/db/access", async (original) => ({
  ...(await original<typeof import("@storybook-studio/db/access")>()),
  createSuggestion: (...args: unknown[]) => createSuggestion(...args),
  decideSuggestion: (...args: unknown[]) => decideSuggestion(...args),
}));
class Redirected extends Error {
  constructor(readonly to: string) {
    super(`redirect ${to}`);
  }
}
vi.mock("next/navigation", () => ({
  redirect: (to: string) => {
    throw new Redirected(to);
  },
}));

const { AccessDeniedError } = await import("@storybook-studio/db/access");
const { createSuggestionAction, decideSuggestionAction } = await import("./suggestionActions");

const childA = { kind: "child", childProfileId: "child-a", familyId: "fam-a", parentUserId: "parent-a" } as const;
const parentA = { kind: "parent", parentUserId: "parent-a", familyId: "fam-a", grownUpPinVerified: false } as const;

function form(fields: Record<string, string>) {
  const f = new FormData();
  for (const [k, v] of Object.entries(fields)) f.append(k, v);
  return f;
}

async function redirectOf(run: () => Promise<unknown>) {
  const error = await run().then(
    () => null,
    (e: unknown) => e,
  );
  expect(error).toBeInstanceOf(Redirected);
  return (error as Redirected).to;
}

beforeEach(() => {
  for (const fn of [currentChild, currentParent, createSuggestion, decideSuggestion, log]) fn.mockReset();
  currentChild.mockResolvedValue(null);
  currentParent.mockResolvedValue(null);
});

describe("createSuggestionAction", () => {
  const words = { bookId: "book-a", number: "2", pageId: "page-1", kind: "words", text: "The dragon flew home.", sticker: "star" };

  it("allowed: the parent leaves new words, as the session's parent; a sticker only goes on a note", async () => {
    currentParent.mockResolvedValue(parentA);
    createSuggestion.mockResolvedValue({ stored: true });
    expect(await redirectOf(() => createSuggestionAction(form(words)))).toBe("/books/book-a/pages/2?suggestion=sent");
    expect(createSuggestion).toHaveBeenCalledWith({ db, actor: parentA }, "page-1", { kind: "words", text: "The dragon flew home." });
    await redirectOf(() => createSuggestionAction(form({ ...words, kind: "note", text: "Lovely!" })));
    expect(createSuggestion).toHaveBeenLastCalledWith({ db, actor: parentA }, "page-1", { kind: "note", text: "Lovely!", sticker: "star" });
  });

  it("a suggestion the filter refused comes back as not sent, never why", async () => {
    currentParent.mockResolvedValue(parentA);
    createSuggestion.mockResolvedValue({ stored: false });
    expect(await redirectOf(() => createSuggestionAction(form(words)))).toBe("/books/book-a/pages/2?suggestion=not_sent");
  });

  it("denied: in kid mode the child is the actor and the data layer refuses; signed out reaches nothing", async () => {
    currentChild.mockResolvedValue(childA);
    currentParent.mockResolvedValue(parentA);
    createSuggestion.mockRejectedValue(new AccessDeniedError("child_not_allowed"));
    expect(await redirectOf(() => createSuggestionAction(form(words)))).toBe("/books/book-a/pages/2?suggestion=failed");
    expect(createSuggestion).toHaveBeenCalledWith({ db, actor: childA }, "page-1", expect.anything());
    currentChild.mockResolvedValue(null);
    currentParent.mockResolvedValue(null);
    createSuggestion.mockReset();
    expect(await redirectOf(() => createSuggestionAction(form(words)))).toBe("/kids");
    expect(createSuggestion).not.toHaveBeenCalled();
  });

  it("rejects malformed input before the data layer", async () => {
    currentParent.mockResolvedValue(parentA);
    expect(await redirectOf(() => createSuggestionAction(form({ ...words, kind: "poem" })))).toBe("/kids");
    expect(await redirectOf(() => createSuggestionAction(form({ ...words, kind: "note", sticker: "rocket" })))).toBe("/kids");
    expect(createSuggestion).not.toHaveBeenCalled();
  });
});

describe("decideSuggestionAction", () => {
  it("allowed: the child takes it, as the kid-mode child, and gets back the words now on the page", async () => {
    currentChild.mockResolvedValue(childA);
    currentParent.mockResolvedValue(parentA);
    decideSuggestion.mockResolvedValue({ text: "The dragon flew home." });
    expect(await decideSuggestionAction({ suggestionId: "sug-1", decision: "take" })).toEqual({ ok: true, text: "The dragon flew home." });
    expect(decideSuggestion).toHaveBeenCalledWith({ db, actor: childA }, "sug-1", "take");
    decideSuggestion.mockResolvedValue({ text: null });
    expect(await decideSuggestionAction({ suggestionId: "sug-1", decision: "dismiss" })).toEqual({ ok: true, text: null });
  });

  it("denied: the data layer refuses (a sibling's page) comes back as failed; signed out reaches nothing", async () => {
    currentChild.mockResolvedValue(childA);
    decideSuggestion.mockRejectedValue(new AccessDeniedError("not_your_page"));
    expect(await decideSuggestionAction({ suggestionId: "sug-1", decision: "take" })).toEqual({ ok: false, reason: "failed" });
    currentChild.mockResolvedValue(null);
    decideSuggestion.mockReset();
    expect(await decideSuggestionAction({ suggestionId: "sug-1", decision: "take" })).toEqual({ ok: false, reason: "signed_out" });
    expect(decideSuggestion).not.toHaveBeenCalled();
  });

  it("rejects a malformed decision or extra fields before the data layer", async () => {
    currentChild.mockResolvedValue(childA);
    expect(await decideSuggestionAction({ suggestionId: "sug-1", decision: "keep" })).toEqual({ ok: false, reason: "failed" });
    expect(await decideSuggestionAction({ suggestionId: "sug-1", decision: "take", actor: "parent-a" })).toEqual({ ok: false, reason: "failed" });
    expect(decideSuggestion).not.toHaveBeenCalled();
  });
});
