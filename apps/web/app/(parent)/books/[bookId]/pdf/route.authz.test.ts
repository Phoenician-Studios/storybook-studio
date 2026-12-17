import { beforeEach, describe, expect, it, vi } from "vitest";

// Route authorization test for /books/<bookId>/pdf (SS-104): POST asks for
// the parent's PDF of an approved book and sends its print-render message;
// GET signs a fresh short-lived URL and redirects to it. The actor is the
// verified parent session (none in kid mode); the data-access layer checks
// the policy (family parent, grown-up PIN, VPC) and the gate, tested in
// packages/db/test/access/bookPdf.authz.test.ts. Synthetic data only.

const currentParent = vi.fn();
const requestBookPdf = vi.fn();
const getBookPdf = vi.fn();
const abandonBookPdf = vi.fn();
const send = vi.fn();
const log = vi.fn();
const db = { synthetic: true };
const media = { bucket: { synthetic: "bucket" }, signingSecret: "synthetic" };
let queue: { send: typeof send } | undefined = { send };
const releasePictureOptions = vi.fn<(...args: unknown[]) => Promise<object>>(async () => ({}));
vi.mock("@/lib/moderation/server", () => ({ releasePictureOptions: (...args: unknown[]) => releasePictureOptions(...args) }));
vi.mock("@/lib/auth", () => ({ currentParent: () => currentParent() }));
vi.mock("@/lib/bindings", () => ({
  getBindings: async () => ({
    db,
    media,
    appEnv: "local",
    printRenderQueue: queue,
  }),
}));
vi.mock("@/lib/log", () => ({
  serverLog: { log: (...args: unknown[]) => log(...args) },
  errorName: (e: unknown) => (e instanceof Error ? e.name : "unknown"),
}));
vi.mock("@storybook-studio/db/access", async (original) => ({
  ...(await original<typeof import("@storybook-studio/db/access")>()),
  requestBookPdf: (...args: unknown[]) => requestBookPdf(...args),
  getBookPdf: (...args: unknown[]) => getBookPdf(...args),
  abandonBookPdf: (...args: unknown[]) => abandonBookPdf(...args),
}));

const { AccessDeniedError, BookPdfRateLimitedError, BookPdfUnavailableError } = await import("@storybook-studio/db/access");
const { GET, POST } = await import("./route");

const parentA = {
  kind: "parent",
  parentUserId: "parent-a",
  familyId: "fam-a",
  grownUpPinVerified: true,
} as const;
const pdfId = "00000000-0000-4000-8000-0000000000f1";
const params = (bookId = "book-a") => ({ params: Promise.resolve({ bookId }) });
const post = (bookId = "book-a", origin = "http://localhost:3000") =>
  POST(
    new Request(`http://localhost:3000/books/${bookId}/pdf`, {
      method: "POST",
      headers: { origin },
    }),
    params(bookId),
  );
const get = (bookId = "book-a") => GET(new Request(`http://localhost:3000/books/${bookId}/pdf`), params(bookId));
const location = (r: Response) => new URL(r.headers.get("location") ?? "").pathname + new URL(r.headers.get("location") ?? "").search;

beforeEach(() => {
  for (const fn of [currentParent, requestBookPdf, getBookPdf, abandonBookPdf, send, log]) fn.mockReset();
  queue = { send };
  send.mockResolvedValue(undefined);
});

describe("POST /books/[bookId]/pdf", () => {
  it("allowed: the parent's request queues a PDF, as the session's parent, and sends an IDs-only message", async () => {
    currentParent.mockResolvedValue(parentA);
    requestBookPdf.mockResolvedValue({ kind: "queued", bookPdfId: pdfId });
    const response = await post();
    expect(requestBookPdf).toHaveBeenCalledWith({ db, actor: parentA }, media.bucket, "book-a", expect.any(Number), {});
    expect(releasePictureOptions).toHaveBeenCalledWith({ db, actor: parentA }, parentA.familyId, "book-a");
    expect(response.status).toBe(303);
    expect(location(response)).toBe("/books/book-a/preview");
    expect(send).toHaveBeenCalledTimes(1);
    expect(send.mock.calls[0]?.[0]).toMatchObject({
      v: 1,
      kind: "print-render.book-pdf",
      bookPdfId: pdfId,
    });
    expect(Object.keys(send.mock.calls[0]?.[0] ?? {}).sort()).toEqual(["bookPdfId", "enqueuedAt", "jobId", "kind", "v"]);
  });

  it("sends nothing when a PDF is already being made or ready", async () => {
    currentParent.mockResolvedValue(parentA);
    requestBookPdf.mockResolvedValue({ kind: "preparing" });
    expect((await post()).status).toBe(303);
    requestBookPdf.mockResolvedValue({ kind: "ready" });
    expect((await post()).status).toBe(303);
    expect(send).not.toHaveBeenCalled();
  });

  it("denied: a cross-site form, no parent session (signed out, or kid mode), and nothing is queued", async () => {
    currentParent.mockResolvedValue(parentA);
    expect((await post("book-a", "https://evil.example")).status).toBe(403);
    currentParent.mockResolvedValue(null);
    const response = await post();
    expect(location(response)).toBe("/sign-in");
    expect(requestBookPdf).not.toHaveBeenCalled();
  });

  it("denied: no PIN asks for it again; a child, co-author or another family's parent goes to the family page", async () => {
    currentParent.mockResolvedValue({ ...parentA, grownUpPinVerified: false });
    requestBookPdf.mockRejectedValueOnce(new AccessDeniedError("grown_up_pin_required"));
    expect(location(await post())).toBe("/books/book-a/preview?pdfError=pin");
    const parentC = { ...parentA, parentUserId: "parent-c", familyId: "fam-c" };
    currentParent.mockResolvedValue(parentC);
    requestBookPdf.mockRejectedValueOnce(new AccessDeniedError("outside_family"));
    expect(location(await post())).toBe("/family");
    expect(requestBookPdf).toHaveBeenLastCalledWith({ db, actor: parentC }, media.bucket, "book-a", expect.any(Number), {});
    expect(send).not.toHaveBeenCalled();
  });

  it("maps the gate and the rate limit to plain codes; an unsafe book ID never reaches the data layer", async () => {
    currentParent.mockResolvedValue(parentA);
    requestBookPdf.mockRejectedValueOnce(new BookPdfUnavailableError());
    expect(location(await post())).toBe("/books/book-a/preview?pdfError=unavailable");
    requestBookPdf.mockRejectedValueOnce(new BookPdfRateLimitedError());
    expect(location(await post())).toBe("/books/book-a/preview?pdfError=rate_limited");
    expect(location(await post("../admin"))).toBe("/family");
    expect(requestBookPdf).toHaveBeenCalledTimes(2);
  });

  it("without the queue binding, says it failed and alerts", async () => {
    currentParent.mockResolvedValue(parentA);
    queue = undefined;
    requestBookPdf.mockResolvedValue({ kind: "queued", bookPdfId: pdfId });
    expect(location(await post())).toBe("/books/book-a/preview?pdfError=failed");
    expect(log).toHaveBeenCalledWith("error", "book_pdf.queue_missing", {
      alert: true,
    });
    expect(abandonBookPdf).toHaveBeenCalledWith({ db, actor: parentA }, "book-a", pdfId);
  });

  it("a failed send marks the queued PDF failed, so asking again queues a new one", async () => {
    currentParent.mockResolvedValue(parentA);
    requestBookPdf.mockResolvedValue({ kind: "queued", bookPdfId: pdfId });
    send.mockRejectedValue(new Error("synthetic queue outage"));
    expect(location(await post())).toBe("/books/book-a/preview?pdfError=failed");
    expect(abandonBookPdf).toHaveBeenCalledWith({ db, actor: parentA }, "book-a", pdfId);
    expect(log).toHaveBeenCalledWith("error", "book_pdf.request_failed", expect.objectContaining({ alert: true }));
  });
});

describe("GET /books/[bookId]/pdf", () => {
  it("allowed: redirects the parent to a freshly signed URL for the ready PDF", async () => {
    currentParent.mockResolvedValue(parentA);
    getBookPdf.mockResolvedValue({
      kind: "ready",
      url: "/books/book-a/pdf/v1.synthetic.token",
      byteSize: 10,
      expiresAt: new Date(),
    });
    const response = await get();
    expect(getBookPdf).toHaveBeenCalledWith({ db, actor: parentA }, media, "book-a", {});
    // SS-107 (Codex, PR #87): a ready PDF is handed out only under the family's picture rule.
    expect(releasePictureOptions).toHaveBeenCalledWith({ db, actor: parentA }, parentA.familyId, "book-a");
    expect(location(response)).toBe("/books/book-a/pdf/v1.synthetic.token");
    expect(JSON.stringify(log.mock.calls)).not.toContain("v1.synthetic.token");
  });

  it("not ready: back to the print checks", async () => {
    currentParent.mockResolvedValue(parentA);
    getBookPdf.mockResolvedValue({ kind: "preparing" });
    expect(location(await get())).toBe("/books/book-a/preview");
  });

  it("denied: signed out or kid mode, no PIN, another family", async () => {
    currentParent.mockResolvedValue(null);
    expect(location(await get())).toBe("/sign-in");
    currentParent.mockResolvedValue({ ...parentA, grownUpPinVerified: false });
    getBookPdf.mockRejectedValueOnce(new AccessDeniedError("grown_up_pin_required"));
    expect(location(await get())).toBe("/books/book-a/preview?pdfError=pin");
    currentParent.mockResolvedValue({ ...parentA, familyId: "fam-c" });
    getBookPdf.mockRejectedValueOnce(new AccessDeniedError("outside_family"));
    expect(location(await get())).toBe("/family");
  });
});
