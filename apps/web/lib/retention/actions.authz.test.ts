import { beforeEach, describe, expect, it, vi } from "vitest";

// Authorization test for "Keep this draft" (SS-115). The actor always comes
// from the verified session; the form names only the book, and the
// data-access layer refuses another family's book. Synthetic data only.

const currentParent = vi.fn();
const keepDraft = vi.fn();
vi.mock("@/lib/auth", () => ({ currentParent: () => currentParent() }));
vi.mock("@/lib/bindings", () => ({ getBindings: async () => ({ db, appEnv: "local" }) }));
vi.mock("@/lib/log", () => ({ serverLog: { log: () => undefined }, errorName: (e: unknown) => (e instanceof Error ? e.name : "unknown") }));
vi.mock("@storybook-studio/db/access", async (original) => ({
  ...(await original<typeof import("@storybook-studio/db/access")>()),
  keepDraft: (...args: unknown[]) => keepDraft(...args),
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

const db = { synthetic: true };
const { AccessDeniedError } = await import("@storybook-studio/db/access");
const { keepDraftAction } = await import("./actions");

const parentA = { kind: "parent", parentUserId: "parent-a", familyId: "fam-a", grownUpPinVerified: false } as const;

function form(fields: Record<string, string>): FormData {
  const data = new FormData();
  for (const [key, value] of Object.entries(fields)) data.set(key, value);
  return data;
}

beforeEach(() => {
  currentParent.mockReset();
  keepDraft.mockReset();
});

describe("keepDraftAction", () => {
  it("allowed: keeps the parent's own draft, as the session's parent", async () => {
    currentParent.mockResolvedValue(parentA);
    keepDraft.mockResolvedValue(undefined);
    await expect(keepDraftAction(form({ bookId: "book-a" }))).rejects.toMatchObject({ to: "/family?draft=kept" });
    expect(keepDraft).toHaveBeenCalledWith({ db, actor: parentA }, "book-a");
  });

  it("denied: signed out goes to sign-in and keeps nothing", async () => {
    currentParent.mockResolvedValue(null);
    await expect(keepDraftAction(form({ bookId: "book-a" }))).rejects.toMatchObject({ to: "/sign-in" });
    expect(keepDraft).not.toHaveBeenCalled();
  });

  it("cross-family: another family's book is refused by the policy, with a generic message", async () => {
    currentParent.mockResolvedValue(parentA);
    keepDraft.mockRejectedValue(new AccessDeniedError("outside_family"));
    await expect(keepDraftAction(form({ bookId: "book-of-family-b" }))).rejects.toMatchObject({ to: "/family?draft=failed" });
  });

  it("ignores a family or parent ID in the form", async () => {
    currentParent.mockResolvedValue(parentA);
    keepDraft.mockResolvedValue(undefined);
    await expect(keepDraftAction(form({ bookId: "book-a", familyId: "fam-b", parentUserId: "parent-b" }))).rejects.toMatchObject({ to: "/family?draft=kept" });
    expect(keepDraft).toHaveBeenCalledWith({ db, actor: parentA }, "book-a");
  });

  it("rejects a missing book ID", async () => {
    currentParent.mockResolvedValue(parentA);
    await expect(keepDraftAction(form({}))).rejects.toMatchObject({ to: "/family?draft=failed" });
    expect(keepDraft).not.toHaveBeenCalled();
  });
});
