import { beforeEach, describe, expect, it, vi } from "vitest";

// Authorization test for the delete-a-book action (SS-230). The actor is the
// verified parent session, never the form; the data-access layer decides
// (bookDeletion.authz in packages/db). Synthetic data only.

const currentParent = vi.fn();
const deleteBook = vi.fn();
const log = vi.fn();
const db = { synthetic: true };
const media = { bucket: { synthetic: true } };
vi.mock("@/lib/auth", () => ({ currentParent: () => currentParent() }));
vi.mock("@/lib/bindings", () => ({ getBindings: async () => ({ db, media }) }));
vi.mock("@/lib/log", () => ({ serverLog: { log: (...args: unknown[]) => log(...args) }, errorName: (e: unknown) => (e instanceof Error ? e.name : "unknown") }));
vi.mock("@storybook-studio/db/access", async (original) => ({
  ...(await original<typeof import("@storybook-studio/db/access")>()),
  deleteBook: (...args: unknown[]) => deleteBook(...args),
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

const { AccessDeniedError, BookOnOrderError, DeletionOnHoldError } = await import("@storybook-studio/db/access");
const { deleteBookAction } = await import("./deleteAction");

const parentA = { kind: "parent", parentUserId: "parent-a", familyId: "fam-a", grownUpPinVerified: true } as const;

async function outcome(fields: Record<string, string>): Promise<string> {
  const form = new FormData();
  for (const [k, v] of Object.entries(fields)) form.set(k, v);
  const error = await deleteBookAction(form).catch((e: unknown) => e);
  expect(error).toBeInstanceOf(Redirected);
  return (error as Redirected).to;
}
const ticked = { bookId: "book-a", confirmDelete: "yes" };

beforeEach(() => {
  for (const fn of [currentParent, deleteBook, log]) fn.mockReset();
  currentParent.mockResolvedValue(parentA);
  deleteBook.mockResolvedValue({ pages: 2, files: 3, filesPending: 0 });
});

describe("deleteBookAction", () => {
  it("allowed: deletes the book as the session's parent, whatever family the form names", async () => {
    expect(await outcome({ ...ticked, familyId: "fam-b", parentUserId: "parent-b" })).toBe("/family?bookDeleted=1");
    expect(deleteBook).toHaveBeenCalledWith({ db, actor: parentA }, media, "book-a");
    expect(log).toHaveBeenCalledWith("info", "book.deleted", { pages: 2, files: 3, filesPending: 0 });
  });

  it("denied: signed out, or in kid mode, deletes nothing", async () => {
    currentParent.mockResolvedValue(null);
    expect(await outcome(ticked)).toBe("/sign-in");
    expect(deleteBook).not.toHaveBeenCalled();
  });

  it("without the tick, nothing is deleted", async () => {
    expect(await outcome({ bookId: "book-a" })).toBe("/books/book-a/delete?error=confirm");
    expect(await outcome({ bookId: "//evil.example", confirmDelete: "no" })).toBe("/family");
    expect(deleteBook).not.toHaveBeenCalled();
  });

  it.each([
    ["pin", new AccessDeniedError("grown_up_pin_required")],
    ["failed", new AccessDeniedError("outside_family")],
    ["held", new DeletionOnHoldError()],
    ["ordered", new BookOnOrderError()],
  ])("denied: comes back with a generic %s", async (code, error) => {
    deleteBook.mockRejectedValue(error);
    expect(await outcome(ticked)).toBe(`/books/book-a/delete?error=${code}`);
  });
});
