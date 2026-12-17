import { beforeEach, describe, expect, it, vi } from "vitest";

// Route authorization test for GET /books/<bookId>/pdf/<token> (SS-104): the
// signed, short-lived URL for a book's PDF. On top of the token the
// data-access layer needs the family's signed-in parent with the grown-up
// PIN (packages/db/test/access/bookPdf.authz.test.ts); a child session has
// no parent actor. Every refusal is the same 404. Synthetic data only.

const currentParent = vi.fn();
const readBookPdf = vi.fn();
const log = vi.fn();
const db = { synthetic: true };
const media = { bucket: {}, signingSecret: "synthetic" };
const releasePictureOptions = vi.fn<(...args: unknown[]) => Promise<object>>(async () => ({}));
vi.mock("@/lib/moderation/server", () => ({ releasePictureOptions: (...args: unknown[]) => releasePictureOptions(...args) }));
vi.mock("@/lib/auth", () => ({ currentParent: () => currentParent() }));
vi.mock("@/lib/bindings", () => ({
  getBindings: async () => ({ db, media, appEnv: "local" }),
}));
vi.mock("@/lib/log", () => ({
  serverLog: { log: (...args: unknown[]) => log(...args) },
  errorName: (e: unknown) => (e instanceof Error ? e.name : "unknown"),
}));
vi.mock("@storybook-studio/db/access", async (original) => ({
  ...(await original<typeof import("@storybook-studio/db/access")>()),
  readBookPdf: (...args: unknown[]) => readBookPdf(...args),
}));

const { AccessDeniedError, MediaNotConfiguredError } = await import("@storybook-studio/db/access");
const { GET } = await import("./route");

const token = "v1.synthetic.token";
const parentA = {
  kind: "parent",
  parentUserId: "parent-a",
  familyId: "fam-a",
  grownUpPinVerified: true,
} as const;
const call = () =>
  GET(new Request(`http://localhost:3000/books/book-a/pdf/${token}`), {
    params: Promise.resolve({ bookId: "book-a", token }),
  });

beforeEach(() => {
  currentParent.mockReset();
  readBookPdf.mockReset();
  log.mockReset();
});

describe("GET /books/[bookId]/pdf/[token]", () => {
  it("allowed: streams the PDF as an uncached attachment, with no title in the file name", async () => {
    currentParent.mockResolvedValue(parentA);
    readBookPdf.mockResolvedValue({
      ok: true,
      body: new Response("%PDF-synthetic").body,
      size: 14,
      filename: "storybook-2026-12-17.pdf",
    });
    const response = await call();
    expect(readBookPdf).toHaveBeenCalledWith({ db, actor: parentA }, media, "book-a", token, {});
    // SS-107 (Codex, PR #87): the download is checked against the family's picture rule too.
    expect(releasePictureOptions).toHaveBeenCalledWith({ db, actor: parentA }, parentA.familyId, "book-a");
    expect(response.status).toBe(200);
    expect(response.headers.get("Content-Type")).toBe("application/pdf");
    expect(response.headers.get("Content-Length")).toBe("14");
    expect(response.headers.get("Content-Disposition")).toBe('attachment; filename="storybook-2026-12-17.pdf"');
    expect(response.headers.get("Cache-Control")).toBe("private, no-store");
    expect(response.headers.get("Referrer-Policy")).toBe("no-referrer");
    expect(await response.text()).toBe("%PDF-synthetic");
  });

  it("denied: without a parent session (signed out, or a child in kid mode) the token alone gets nothing", async () => {
    currentParent.mockResolvedValue(null);
    const response = await call();
    expect(response.status).toBe(303);
    expect(readBookPdf).not.toHaveBeenCalled();
  });

  it("denied: no PIN, or a refused token, is a plain 404 and the token is never logged", async () => {
    currentParent.mockResolvedValue({ ...parentA, grownUpPinVerified: false });
    readBookPdf.mockRejectedValueOnce(new AccessDeniedError("grown_up_pin_required"));
    expect((await call()).status).toBe(404);
    readBookPdf.mockResolvedValueOnce({
      ok: false,
      status: 404,
      reason: "expired",
    });
    expect((await call()).status).toBe(404);
    expect(JSON.stringify(log.mock.calls)).not.toContain(token);
  });

  it("cross-family: another family's parent with the token gets the same 404", async () => {
    const parentB = { ...parentA, parentUserId: "parent-b", familyId: "fam-b" };
    currentParent.mockResolvedValue(parentB);
    readBookPdf.mockRejectedValue(new AccessDeniedError("outside_family"));
    const response = await call();
    expect(readBookPdf).toHaveBeenCalledWith({ db, actor: parentB }, media, "book-a", token, {});
    expect(response.status).toBe(404);
  });

  it("fails closed without the signing secret", async () => {
    currentParent.mockResolvedValue(parentA);
    readBookPdf.mockRejectedValue(new MediaNotConfiguredError());
    expect((await call()).status).toBe(503);
  });
});
