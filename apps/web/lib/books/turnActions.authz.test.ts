import { beforeEach, describe, expect, it, vi } from "vitest";

// Authorization test for passing the turn (SS-89). The actor is the verified
// session (the kid-mode child first, else the parent), never the form; the
// data-access layer checks `book.passTurn` and who may be next (packages/db
// turns.authz). Synthetic data only.

const currentChild = vi.fn();
const currentParent = vi.fn();
const passTurn = vi.fn();
const log = vi.fn();
const sender = { send: vi.fn() };
const db = { synthetic: true };
vi.mock("@/lib/auth", () => ({ currentChild: () => currentChild(), currentParent: () => currentParent() }));
vi.mock("@/lib/bindings", () => ({ getBindings: async () => ({ db, appEnv: "local", emailSettings: { APP_ENV: "local" } }) }));
vi.mock("@/lib/email", () => ({ emailSenderFor: () => sender }));
vi.mock("@/lib/log", () => ({ serverLog: { log: (...args: unknown[]) => log(...args) }, errorName: (e: unknown) => (e instanceof Error ? e.name : "unknown") }));
vi.mock("@storybook-studio/db/access", async (original) => ({
  ...(await original<typeof import("@storybook-studio/db/access")>()),
  passTurn: (...args: unknown[]) => passTurn(...args),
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
const { passTurnAction } = await import("./turnActions");

const childA = { kind: "child", childProfileId: "child-a", familyId: "fam-a", parentUserId: "parent-a" } as const;
const parentA = { kind: "parent", parentUserId: "parent-a", familyId: "fam-a", grownUpPinVerified: false } as const;
const fields = { bookId: "book-a", fromPage: "3", next: "child:child-a", pageNumber: "4", task: "draw" };

function form(values: Record<string, string>) {
  const f = new FormData();
  for (const [k, v] of Object.entries(values)) f.append(k, v);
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
  for (const fn of [currentChild, currentParent, passTurn, log]) fn.mockReset();
  currentChild.mockResolvedValue(null);
  currentParent.mockResolvedValue(null);
  passTurn.mockResolvedValue({ turn: {}, alerts: { sent: 1, failed: 0 } });
});

describe("passTurnAction", () => {
  it("allowed: the parent passes the turn to a child, as the session's parent, with the email sender", async () => {
    currentParent.mockResolvedValue(parentA);
    expect(await redirectOf(() => passTurnAction(form(fields)))).toBe("/books/book-a/pages/3?turn=passed");
    expect(passTurn).toHaveBeenCalledWith(
      { db, actor: parentA },
      "book-a",
      { next: { kind: "child", childProfileId: "child-a" }, pageNumber: 4, task: "draw" },
      { email: sender },
    );
  });

  it("allowed: in kid mode the child is the actor; 'anywhere' is no page", async () => {
    currentChild.mockResolvedValue(childA);
    currentParent.mockResolvedValue(parentA);
    await redirectOf(() => passTurnAction(form({ ...fields, next: "parent:parent-a", pageNumber: "", task: "write" })));
    expect(passTurn).toHaveBeenCalledWith({ db, actor: childA }, "book-a", { next: { kind: "parent", parentUserId: "parent-a" }, pageNumber: null, task: "write" }, { email: sender });
  });

  it("logs failed alerts by count only, never who", async () => {
    currentParent.mockResolvedValue(parentA);
    passTurn.mockResolvedValue({ turn: {}, alerts: { sent: 0, failed: 2 } });
    expect(await redirectOf(() => passTurnAction(form(fields)))).toBe("/books/book-a/pages/3?turn=passed");
    expect(log).toHaveBeenCalledWith("warn", "turn.alert_failed", { sent: 0, failed: 2 });
  });

  it("denied: the data layer refuses (a child not on the book, someone not on the book next) comes back as failed", async () => {
    currentChild.mockResolvedValue(childA);
    passTurn.mockRejectedValueOnce(new AccessDeniedError("not_a_contributor"));
    expect(await redirectOf(() => passTurnAction(form(fields)))).toBe("/books/book-a/pages/3?turn=failed");
    passTurn.mockRejectedValueOnce(new InvalidInputError("next"));
    expect(await redirectOf(() => passTurnAction(form(fields)))).toBe("/books/book-a/pages/3?turn=failed");
    // A part the next person can't do there gets its own message.
    passTurn.mockRejectedValueOnce(new InvalidInputError("task"));
    expect(await redirectOf(() => passTurnAction(form(fields)))).toBe("/books/book-a/pages/3?turn=cant");
  });

  it("denied: signed out reaches nothing; malformed input is refused before the data layer", async () => {
    expect(await redirectOf(() => passTurnAction(form(fields)))).toBe("/kids");
    currentParent.mockResolvedValue(parentA);
    expect(await redirectOf(() => passTurnAction(form({ ...fields, next: "staff:x" })))).toBe("/kids");
    expect(await redirectOf(() => passTurnAction(form({ ...fields, task: "sing" })))).toBe("/kids");
    expect(passTurn).not.toHaveBeenCalled();
  });

  it("ignores fields it doesn't read: Next.js's own action fields, or an actor someone added", async () => {
    currentParent.mockResolvedValue(parentA);
    const withExtras = form({ ...fields, $ACTION_ID_0123456789abcdef: "", $ACTION_REF_1: "", actor: "parent-c" });
    expect(await redirectOf(() => passTurnAction(withExtras))).toBe("/books/book-a/pages/3?turn=passed");
    expect(passTurn).toHaveBeenCalledWith({ db, actor: parentA }, "book-a", expect.anything(), expect.anything());
  });
});
