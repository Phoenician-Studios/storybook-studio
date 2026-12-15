import { beforeEach, describe, expect, it, vi } from "vitest";

// Authorization test for the shared-book server actions (SS-87). The actor
// is the verified parent session, never the form; the data-access layer
// decides (parent-only, own family, VPC to add a child; tested against a
// local D1 in packages/db contributors.authz). Every outcome is a redirect
// back with a generic result. Synthetic data only.

const currentParent = vi.fn();
const setBookContributor = vi.fn();
const setBookMode = vi.fn();
const reassignPageCredit = vi.fn();
const db = { synthetic: true };
vi.mock("@/lib/auth", () => ({ currentParent: () => currentParent() }));
vi.mock("@/lib/bindings", () => ({ getBindings: async () => ({ db, appEnv: "local" }) }));
vi.mock("@/lib/log", () => ({ serverLog: { log: vi.fn() }, errorName: (e: unknown) => (e instanceof Error ? e.name : "unknown") }));
vi.mock("@storybook-studio/db/access", async (original) => ({
  ...(await original<typeof import("@storybook-studio/db/access")>()),
  setBookContributor: (...args: unknown[]) => setBookContributor(...args),
  setBookMode: (...args: unknown[]) => setBookMode(...args),
  reassignPageCredit: (...args: unknown[]) => reassignPageCredit(...args),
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

const { AccessDeniedError, InvalidInputError } = await import("@storybook-studio/db/access");
const { reassignPageCreditAction, setBookModeAction, setContributorRolesAction } = await import("./contributorActions");

const parentA = { kind: "parent", parentUserId: "parent-a", familyId: "fam-a", grownUpPinVerified: false } as const;

function form(fields: Record<string, string | string[]>) {
  const f = new FormData();
  for (const [k, v] of Object.entries(fields)) for (const value of Array.isArray(v) ? v : [v]) f.append(k, value);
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
  for (const fn of [currentParent, setBookContributor, setBookMode, reassignPageCredit]) fn.mockReset();
  currentParent.mockResolvedValue(null);
});

describe("setContributorRolesAction", () => {
  it("allowed: sets a child's roles on the book as the session's parent", async () => {
    currentParent.mockResolvedValue(parentA);
    const to = await redirectOf(() => setContributorRolesAction(form({ bookId: "book-a", personKind: "child", personId: "child-s", role: ["writer", "editor"] })));
    expect(to).toBe("/books/book-a/people?result=saved");
    expect(setBookContributor).toHaveBeenCalledWith({ db, actor: parentA }, "book-a", { kind: "child", childProfileId: "child-s" }, ["writer", "editor"]);
  });

  it("no boxes ticked takes them off the book", async () => {
    currentParent.mockResolvedValue(parentA);
    await redirectOf(() => setContributorRolesAction(form({ bookId: "book-a", personKind: "parent", personId: "parent-a" })));
    expect(setBookContributor).toHaveBeenCalledWith({ db, actor: parentA }, "book-a", { kind: "parent", parentUserId: "parent-a" }, []);
  });

  it("denied: signed out (or kid mode) changes nothing", async () => {
    expect(await redirectOf(() => setContributorRolesAction(form({ bookId: "book-a", personKind: "child", personId: "child-s", role: "writer" })))).toBe("/sign-in");
    expect(setBookContributor).not.toHaveBeenCalled();
  });

  it("cross-family and refusals come back generic; a credited role says so", async () => {
    currentParent.mockResolvedValue({ ...parentA, parentUserId: "parent-c", familyId: "fam-c" });
    setBookContributor.mockRejectedValue(new AccessDeniedError("outside_family"));
    expect(await redirectOf(() => setContributorRolesAction(form({ bookId: "book-a", personKind: "child", personId: "child-s", role: "writer" })))).toBe("/books/book-a/people?result=failed");
    setBookContributor.mockRejectedValue(new InvalidInputError("credited"));
    expect(await redirectOf(() => setContributorRolesAction(form({ bookId: "book-a", personKind: "child", personId: "child-a" })))).toBe("/books/book-a/people?result=credited");
  });

  it("refuses an unknown role or person kind without calling the data layer", async () => {
    currentParent.mockResolvedValue(parentA);
    for (const f of [
      { bookId: "book-a", personKind: "child", personId: "child-s", role: "author" },
      { bookId: "book-a", personKind: "teacher", personId: "t", role: "writer" },
    ]) {
      expect(await redirectOf(() => setContributorRolesAction(form(f)))).toBe("/books/book-a/people?result=failed");
    }
    expect(setBookContributor).not.toHaveBeenCalled();
  });
});

describe("setBookModeAction", () => {
  it("allowed: sets the mode as the session's parent", async () => {
    currentParent.mockResolvedValue(parentA);
    expect(await redirectOf(() => setBookModeAction(form({ bookId: "book-a", mode: "co" })))).toBe("/books/book-a/people?result=saved");
    expect(setBookMode).toHaveBeenCalledWith({ db, actor: parentA }, "book-a", "co");
  });

  it("denied and cross-family: signed out changes nothing; a refusal comes back generic", async () => {
    expect(await redirectOf(() => setBookModeAction(form({ bookId: "book-a", mode: "co" })))).toBe("/sign-in");
    currentParent.mockResolvedValue({ ...parentA, familyId: "fam-c" });
    setBookMode.mockRejectedValue(new AccessDeniedError("outside_family"));
    expect(await redirectOf(() => setBookModeAction(form({ bookId: "book-a", mode: "co" })))).toBe("/books/book-a/people?result=failed");
  });
});

describe("reassignPageCreditAction (SS-88)", () => {
  const fields = { bookId: "book-a", pageId: "page-1", part: "writer", person: "child:child-s" };

  it("allowed: gives the page's words to a child, as the session's parent", async () => {
    currentParent.mockResolvedValue(parentA);
    expect(await redirectOf(() => reassignPageCreditAction(form(fields)))).toBe("/books/book-a/people?result=saved");
    expect(reassignPageCredit).toHaveBeenCalledWith({ db, actor: parentA }, "page-1", "writer", { kind: "child", childProfileId: "child-s" });
  });

  it("someone without a covering role comes back with a plain explanation", async () => {
    currentParent.mockResolvedValue(parentA);
    reassignPageCredit.mockRejectedValue(new InvalidInputError("person"));
    expect(await redirectOf(() => reassignPageCreditAction(form({ ...fields, person: "parent:parent-a" })))).toBe("/books/book-a/people?result=no_role");
  });

  it("denied: no parent session (kid mode) never reaches the data layer", async () => {
    expect(await redirectOf(() => reassignPageCreditAction(form(fields)))).toBe("/sign-in");
    expect(reassignPageCredit).not.toHaveBeenCalled();
  });

  it("denied: the policy refuses (another family's page) comes back as failed", async () => {
    currentParent.mockResolvedValue(parentA);
    reassignPageCredit.mockRejectedValue(new AccessDeniedError("outside_family"));
    expect(await redirectOf(() => reassignPageCreditAction(form(fields)))).toBe("/books/book-a/people?result=failed");
  });

  it("rejects a malformed part or person before the data layer", async () => {
    currentParent.mockResolvedValue(parentA);
    expect(await redirectOf(() => reassignPageCreditAction(form({ ...fields, part: "cover" })))).toBe("/books/book-a/people?result=failed");
    expect(await redirectOf(() => reassignPageCreditAction(form({ ...fields, person: "staff:x" })))).toBe("/books/book-a/people?result=failed");
    expect(reassignPageCredit).not.toHaveBeenCalled();
  });
});
